import { readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { previewResourceBackfill } from '../apps/server/src/modules/resource-center-backfill.ts';

export const requiredIndexes = ['resource_items_asset', 'resource_items_category', 'resource_sources_personal',
  'snapshot_image_archive_queue', 'resource_sources_snapshot', 'resource_items_generation',
  'resource_sources_generation', 'resource_hidden_personal', 'assets_resource_cover',
  'image_fingerprints_content', 'resource_image_group_members_group'];

type Options = { workspaceId?: string; sampleSize: number; origin?: string; expectedRelease?: string };
export function parseOptions(args: string[]): Options {
  const values = new Map<string, string>();
  for (const arg of args) {
    const match = /^--(workspace-id|sample-size|origin|expected-release)=(.+)$/.exec(arg);
    if (!match || values.has(match[1])) throw Error('INVALID_RELEASE_CHECK_ARGUMENT');
    values.set(match[1], match[2]);
  }
  const workspaceId = values.get('workspace-id');
  if (workspaceId && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(workspaceId)) throw Error('INVALID_WORKSPACE');
  const sampleSize = Number(values.get('sample-size') ?? 20);
  if (!Number.isInteger(sampleSize) || sampleSize < 1 || sampleSize > 100) throw Error('INVALID_SAMPLE_SIZE');
  const origin = values.get('origin');
  if (origin) {
    const url = new URL(origin);
    if (url.origin !== origin || url.username || url.password || !['http:', 'https:'].includes(url.protocol)
      || (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw Error('INVALID_ORIGIN');
  }
  return { workspaceId, sampleSize, origin, expectedRelease: values.get('expected-release') };
}

export async function inspectDatabase(pool: pg.Pool, workspaceId?: string, sampleSize = 20) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='30s'");
    const history = await client.query("SELECT to_regclass('commerce.schema_migrations') AS relation");
    const applied = history.rows[0].relation
      ? (await client.query('SELECT version FROM commerce.schema_migrations')).rows.map(row => row.version as string) : [];
    const files = (await readdir(new URL('../apps/server/migrations/postgres/', import.meta.url))).filter(file => file.endsWith('.sql')).sort();
    const missingMigrations = files.filter(file => !applied.includes(file));
    const unknownMigrations = applied.filter(file => !files.includes(file));
    const indexes = await client.query<{ name: string }>(
      "SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='commerce' AND i.indisvalid AND i.indisready AND c.relname=ANY($1::text[])", [requiredIndexes]);
    const missingIndexes = requiredIndexes.filter(name => !indexes.rows.some(row => row.name === name));
    const migrations = { expected: files.length, applied: applied.length, missing: missingMigrations, unknown: unknownMigrations, missingIndexes };
    // An old schema is a blocker, not permission to migrate or query nonexistent columns.
    if (missingMigrations.length || unknownMigrations.length || missingIndexes.length) {
      await client.query('COMMIT');
      return { migrations, workspaces: [], queues: [], snapshots: [], objects: [], eligibleObjects: 0 };
    }
    const spaces = await client.query<{ id: string }>('SELECT id FROM workspaces WHERE ($1::uuid IS NULL OR id=$1) ORDER BY id', [workspaceId ?? null]);
    if (workspaceId && !spaces.rowCount) throw Error('WORKSPACE_NOT_FOUND');
    const workspaces = [];
    for (const space of spaces.rows) workspaces.push(await previewResourceBackfill(client, space.id));
    const queues = await client.query<{ status: string; count: number; overdue: number }>(
      "SELECT status,count(*)::int AS count,count(*) FILTER(WHERE status='pending' AND available_at<now()-interval '10 minutes')::int AS overdue FROM outbox_events WHERE topic='resource-center' AND ($1::uuid IS NULL OR workspace_id=$1) GROUP BY status ORDER BY status", [workspaceId ?? null]);
    const snapshots = await client.query<{ status: string; count: number; overdue: number }>(
      "SELECT si.archive_status AS status,count(*)::int AS count,count(*) FILTER(WHERE si.archive_status='pending' AND si.created_at<now()-interval '10 minutes')::int AS overdue FROM selection_snapshot_items si JOIN selection_snapshots s ON s.id=si.snapshot_id WHERE ($1::uuid IS NULL OR s.workspace_id=$1) GROUP BY si.archive_status ORDER BY si.archive_status", [workspaceId ?? null]);
    const eligible = "FROM assets a WHERE a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0 AND ($1::uuid IS NULL OR a.workspace_id=$1) AND EXISTS(SELECT 1 FROM resource_items ri JOIN resource_item_sources rs ON rs.resource_id=ri.id AND rs.workspace_id=ri.workspace_id WHERE ri.workspace_id=a.workspace_id AND ri.asset_id=a.id AND rs.revoked_at IS NULL)";
    const count = await client.query<{ count: number }>('SELECT count(*)::int AS count ' + eligible, [workspaceId ?? null]);
    const objects = await client.query<{ id: string; bucket: string; objectKey: string; byteSize: string }>(
      'SELECT a.id,a.bucket,a.object_key AS "objectKey",a.byte_size::text AS "byteSize" ' + eligible + ' ORDER BY a.id LIMIT $2', [workspaceId ?? null, sampleSize]);
    await client.query('COMMIT');
    return { migrations, workspaces, queues: queues.rows, snapshots: snapshots.rows, objects: objects.rows, eligibleObjects: count.rows[0].count };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export async function inspectStorage(objects: Awaited<ReturnType<typeof inspectDatabase>>['objects'], eligible: number) {
  const configured = Boolean(process.env.STORAGE_ACCESS_KEY && process.env.STORAGE_SECRET_KEY);
  const results: { assetId: string; status: string }[] = [];
  if (!configured) return { status: 'not-configured', eligible, sampled: 0, results };
  const client = new S3Client({ endpoint: process.env.STORAGE_ENDPOINT, region: process.env.STORAGE_REGION ?? 'us-east-1',
    forcePathStyle: process.env.STORAGE_FORCE_PATH_STYLE === 'true' || process.env.STORAGE_PROVIDER === 'minio', maxAttempts: 1,
    credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY!, secretAccessKey: process.env.STORAGE_SECRET_KEY! } });
  try {
    for (const object of objects) {
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket: object.bucket, Key: object.objectKey }), { abortSignal: AbortSignal.timeout(8000) });
        results.push({ assetId: object.id, status: String(head.ContentLength) === object.byteSize ? 'present' : 'size-mismatch' });
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        results.push({ assetId: object.id, status: status === 404 ? 'missing' : status === 403 ? 'access-denied' : 'unreachable' });
      }
    }
  } finally { client.destroy(); }
  return { status: results.length ? results.every(row => row.status === 'present') ? 'sample-passed' : 'failed' : 'no-sample', eligible, sampled: results.length, results };
}

export async function inspectRuntime(origin?: string, expectedRelease?: string) {
  if (!origin) return { status: 'not-verified', reason: 'ORIGIN_REQUIRED' };
  try {
    const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(8000), redirect: 'error' });
    const envelope = await response.json() as { data?: { status?: string; database?: string; release?: string } };
    const health = envelope.data ?? {};
    const route = await fetch(origin + '/api/v1/resource-center/health', { signal: AbortSignal.timeout(8000), redirect: 'error' });
    const healthy = response.ok && health.status === 'healthy' && health.database === 'connected' && route.status === 401;
    return { status: healthy && expectedRelease && health.release === expectedRelease ? 'release-matched' : 'not-verified',
      healthy, routeStatus: route.status, release: health.release ?? null,
      reason: !healthy ? 'HEALTH_OR_AUTH_ROUTE_FAILED' : !expectedRelease ? 'EXPECTED_RELEASE_REQUIRED' : health.release !== expectedRelease ? 'RELEASE_MISMATCH' : null };
  } catch { return { status: 'not-verified', reason: 'RUNTIME_UNREACHABLE' }; }
}

export function releaseBlockers(database: Awaited<ReturnType<typeof inspectDatabase>>, storage: { status: string }, runtime: { status: string }) {
  const blockers: string[] = [];
  if (database.migrations.missing.length || database.migrations.unknown.length || database.migrations.missingIndexes.length) blockers.push('MIGRATION_OR_INDEX_MISMATCH');
  if (database.workspaces.some(ws => ws.sources.some(row => row.missingSources > 0))) blockers.push('HISTORICAL_SOURCE_GAPS');
  if (database.queues.some(row => row.status === 'dead' || row.overdue > 0)) blockers.push('ARCHIVE_QUEUE_NEEDS_ATTENTION');
  if (database.snapshots.some(row => row.status === 'failed' || row.overdue > 0)) blockers.push('SNAPSHOT_ARCHIVE_NEEDS_ATTENTION');
  if (storage.status !== 'sample-passed') blockers.push('STORAGE_SAMPLE_NOT_PASSED');
  if (runtime.status !== 'release-matched') blockers.push('DEPLOYED_RELEASE_NOT_VERIFIED');
  return blockers;
}

export async function main(args = process.argv.slice(2)) {
  const options = parseOptions(args);
  if (!process.env.DATABASE_URL) throw Error('DATABASE_URL_REQUIRED');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000,
    options: '-c search_path=commerce,public -c default_transaction_read_only=on' });
  try {
    const database = await inspectDatabase(pool, options.workspaceId, options.sampleSize);
    const storage = await inspectStorage(database.objects, database.eligibleObjects);
    const runtime = await inspectRuntime(options.origin, options.expectedRelease);
    const blockers = releaseBlockers(database, storage, runtime);
    const { objects: _objects, ...safeDatabase } = database;
    const report = { checkedAt: new Date().toISOString(), mode: 'read-only', writes: 0,
      status: blockers.length ? 'blocked' : 'technical-preflight-passed', blockers,
      database: safeDatabase, storage, runtime,
      acceptance: { productionAccounts: 'not-run', paidProviderGeneration: 'not-run', backupRestore: 'separate-evidence-required' },
      limits: ['A storage sample is not a full object audit.', 'Source presence does not prove every business relationship.',
        'This preflight alone never certifies production acceptance.'] };
    console.log(JSON.stringify(report, null, 2));
    return blockers.length ? 2 : 0;
  } finally { await pool.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => { process.exitCode = code; }).catch(() => {
    console.error(JSON.stringify({ status: 'error', code: 'RELEASE_CHECK_FAILED', detail: 'Check database connectivity, permissions and arguments; credentials are intentionally omitted.' }));
    process.exitCode = 1;
  });
}

