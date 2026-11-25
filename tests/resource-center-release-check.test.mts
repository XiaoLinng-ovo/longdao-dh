import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readdir } from 'node:fs/promises';
import pg from 'pg';
import { billingTestDatabase } from './billing-test-database.mts';
import { localDatabase } from '../scripts/resource-center-backup-rehearsal.mts';
import { inspectDatabase, inspectRuntime, inspectStorage, parseOptions, releaseBlockers } from '../scripts/resource-center-release-check.mts';

test('release check validates scope and never accepts write flags', () => {
  assert.equal(parseOptions([]).sampleSize, 20);
  assert.equal(localDatabase('postgresql://user:password@127.0.0.1/local').hostname, '127.0.0.1');
  for (const url of ['postgresql://user:password@example.test/local', 'postgresql://localhost/local?sslmode=disable', 'https://localhost/local', 'postgresql://localhost/']) assert.throws(() => localDatabase(url));
  assert.equal(parseOptions(['--sample-size=100']).sampleSize, 100);
  for (const args of [['--apply'], ['--workspace-id=x'], ['--sample-size=0'], ['--sample-size=101'],
    ['--sample-size=1', '--sample-size=2'], ['--origin=http://example.test'],
    ['--origin=https://example.test/path'], ['--origin=https://user:secret@example.test']]) assert.throws(() => parseOptions(args));
});

test('runtime requires exact release and authenticated route, not just a health 200', async () => {
  let routeStatus = 401;
  const server = createServer((req, res) => {
    if (req.url === '/api/health') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: { status: 'healthy', database: 'connected', release: 'candidate' } })); }
    else { res.statusCode = routeStatus; res.end('{}'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  try {
    assert.equal((await inspectRuntime()).status, 'not-verified');
    assert.equal((await inspectRuntime(origin)).reason, 'EXPECTED_RELEASE_REQUIRED');
    assert.equal((await inspectRuntime(origin, 'other')).reason, 'RELEASE_MISMATCH');
    assert.equal((await inspectRuntime(origin, 'candidate')).status, 'release-matched');
    routeStatus = 404;
    assert.equal((await inspectRuntime(origin, 'candidate')).reason, 'HEALTH_OR_AUTH_ROUTE_FAILED');
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('storage diagnosis distinguishes absence from permission errors without leaking object keys', async () => {
  const keys = ['STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY', 'STORAGE_ENDPOINT', 'STORAGE_PROVIDER'];
  const saved = keys.map(key => process.env[key]);
  let responseStatus = 200;
  const server = createServer((_req, res) => { res.statusCode = responseStatus; if (responseStatus === 200) res.setHeader('Content-Length', '4'); res.end(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.STORAGE_ACCESS_KEY = 'test-key'; process.env.STORAGE_SECRET_KEY = 'test-secret';
    process.env.STORAGE_PROVIDER = 'minio'; process.env.STORAGE_ENDPOINT = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const objects = [{ id: 'asset', bucket: 'private-bucket', objectKey: 'sensitive/path', byteSize: '4' }];
    assert.equal((await inspectStorage(objects, 1)).status, 'sample-passed');
    assert.equal((await inspectStorage([{ ...objects[0], byteSize: '5' }], 1)).results[0].status, 'size-mismatch');
    for (const [code, label] of [[404, 'missing'], [403, 'access-denied'], [500, 'unreachable']] as const) {
      responseStatus = code; const report = await inspectStorage(objects, 1);
      assert.equal(report.results[0].status, label); assert.ok(!JSON.stringify(report).includes('sensitive/path'));
    }
    delete process.env.STORAGE_ACCESS_KEY;
    assert.equal((await inspectStorage(objects, 1)).status, 'not-configured');
  } finally {
    keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('database preflight is read-only, reports missing migrations/indexes and cannot certify production', { timeout: 120000 }, async () => {
  assert.ok(process.env.DATABASE_URL, 'Database is required; release tests must not silently skip');
  const host = new URL(process.env.DATABASE_URL!).hostname;
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(host), 'Disposable verification is local only');
  const dispose = await billingTestDatabase();
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: '-c search_path=commerce,public -c default_transaction_read_only=on' });
  const setup = new pg.Client({ connectionString: process.env.DATABASE_URL, options: '-c search_path=commerce,public' });
  try {
    await setup.connect();
    const old = await inspectDatabase(pool);
    const migrationFiles = (await readdir(new URL('../apps/server/migrations/postgres/', import.meta.url))).filter(file => file.endsWith('.sql'));
    assert.equal(old.migrations.missing.length, migrationFiles.length);
    assert.equal(old.workspaces.length, 0);
    await setup.query('CREATE TABLE commerce.schema_migrations(version text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
    const files = (await readdir(new URL('../apps/server/migrations/postgres/', import.meta.url))).filter(file => file.endsWith('.sql')).sort();
    for (const file of files) await setup.query('INSERT INTO schema_migrations(version) VALUES($1)', [file]);
    const before = (await setup.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n;
    const current = await inspectDatabase(pool);
    assert.deepEqual(current.migrations.missing, []); assert.deepEqual(current.migrations.missingIndexes, []);
    assert.equal(current.eligibleObjects, 0);
    assert.equal((await setup.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n, before);
    const client = await pool.connect();
    try { await assert.rejects(client.query("INSERT INTO organizations(name) VALUES('must-not-write')"), { code: '25006' }); } finally { client.release(); }
    assert.deepEqual(releaseBlockers(current, { status: 'no-sample' }, { status: 'not-verified' }), ['STORAGE_SAMPLE_NOT_PASSED', 'DEPLOYED_RELEASE_NOT_VERIFIED']);
    assert.deepEqual(releaseBlockers(current, { status: 'sample-passed' }, { status: 'release-matched' }), []);
    current.queues.push({ status: 'dead', count: 1, overdue: 0 });
    current.snapshots.push({ status: 'pending', count: 1, overdue: 1 });
    assert.ok(releaseBlockers(current, { status: 'sample-passed' }, { status: 'release-matched' }).includes('ARCHIVE_QUEUE_NEEDS_ATTENTION'));
    assert.ok(releaseBlockers(current, { status: 'sample-passed' }, { status: 'release-matched' }).includes('SNAPSHOT_ARCHIVE_NEEDS_ATTENTION'));
    const org = randomUUID(), ws = randomUUID(), owner = randomUUID(), asset = randomUUID();
    await setup.query("INSERT INTO organizations(id,name) VALUES($1,'Read-only scope test')", [org]);
    await setup.query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Read-only scope test')", [ws, org]);
    await setup.query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Read-only scope test')", [owner, owner + '@fixture.invalid']);
    await setup.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','unwritten','image','image/png',1,'ready')", [asset, ws]);
    await setup.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,request_id,result) VALUES($1,$2,'asset.create','asset',$3,'preflight-scope','success')", [ws, owner, asset]);
    const scoped = await inspectDatabase(pool, ws);
    assert.equal(scoped.workspaces.length, 1); assert.equal(scoped.workspaces[0].sources[0].missingSources, 1);
    assert.ok(releaseBlockers(scoped, { status: 'sample-passed' }, { status: 'release-matched' }).includes('HISTORICAL_SOURCE_GAPS'));
    assert.equal((await setup.query('SELECT count(*)::int AS n FROM resource_item_sources')).rows[0].n, 0);
    await assert.rejects(inspectDatabase(pool, randomUUID()), /WORKSPACE_NOT_FOUND/);
    await setup.query('DROP INDEX resource_sources_personal');
    assert.deepEqual((await inspectDatabase(pool)).migrations.missingIndexes, ['resource_sources_personal']);
    await setup.query("INSERT INTO schema_migrations(version) VALUES('9999_unknown.sql')");
    assert.deepEqual((await inspectDatabase(pool)).migrations.unknown, ['9999_unknown.sql']);
  } finally { await setup.end(); await pool.end(); await dispose(); }
});

