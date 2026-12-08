import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

export function localDatabase(value: string) {
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.search || url.hash || !url.pathname.slice(1)) throw Error('LOCAL_DATABASE_URL_REQUIRED');
  return url;
}
async function counts(client: pg.Client) {
  const tables = await client.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname='commerce' ORDER BY tablename");
  const result: Record<string, string> = {};
  for (const { tablename } of tables.rows) {
    const identifier = '"' + tablename.replaceAll('"', '""') + '"';
    result[tablename] = (await client.query('SELECT count(*)::text AS count FROM commerce.' + identifier)).rows[0].count;
  }
  return result;
}
function tool(executable: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let diagnostic = ''; child.stderr.on('data', bytes => { diagnostic += bytes.toString(); });
    const timer = setTimeout(() => { child.kill(); reject(Error('BACKUP_TOOL_TIMEOUT')); }, 180000);
    child.on('error', () => { clearTimeout(timer); reject(Error('BACKUP_TOOL_UNAVAILABLE')); });
    child.on('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(Error('BACKUP_TOOL_FAILED_' + code + (diagnostic ? '_SEE_LOCAL_CONFIGURATION' : ''))); });
  });
}
export async function rehearse(pgBin: string) {
  const url = localDatabase(process.env.DATABASE_URL ?? '');
  const runId = randomUUID().replaceAll('-', '');
  const databaseName = 'resource_restore_' + runId;
  const directory = resolve('.local', 'backups', 'resource-center-' + runId);
  await mkdir(directory, { recursive: true });
  const dump = join(directory, 'commerce.dump');
  const bin = resolve(pgBin);
  const extension = process.platform === 'win32' ? '.exe' : '';
  const adminUrl = new URL(url); adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  const source = new pg.Client({ connectionString: url.toString() });
  const restoreUrl = new URL(url); restoreUrl.pathname = '/' + databaseName;
  const restored = new pg.Client({ connectionString: restoreUrl.toString() });
  const env = { ...process.env, PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: decodeURIComponent(url.pathname.slice(1)) };
  let created = false, sourceConnected = false, restoredConnected = false;
  await admin.connect();
  try {
    await source.connect(); sourceConnected = true;
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // Counts and pg_dump use the same exported snapshot, even if normal traffic continues.
    const snapshot = (await source.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
    const before = await counts(source);
    await tool(join(bin, 'pg_dump' + extension), ['--format=custom', '--schema=commerce', '--no-owner', '--no-acl', '--snapshot=' + snapshot, '--file=' + dump], env);
    await source.query('COMMIT');
    await admin.query('CREATE DATABASE "' + databaseName + '"'); created = true;
    await tool(join(bin, 'pg_restore' + extension), ['--exit-on-error', '--no-owner', '--no-acl', '--dbname=' + databaseName, dump], env);
    await restored.connect(); restoredConnected = true;
    const after = await counts(restored);
    const mismatches = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(table => before[table] !== after[table]);
    const report = { checkedAt: new Date().toISOString(), status: mismatches.length ? 'failed' : 'passed', scope: 'local-commerce-schema',
      sourceWrites: 0, exportedSnapshot: true, backupBytes: (await stat(dump)).size, verifiedTables: Object.keys(before).length,
      mismatches, counts: after, disposableRestoreRemoved: false,
      limits: ['Not a production backup.', 'Object-storage bytes and PostgreSQL roles/extensions are outside this schema backup.', 'Row counts are not byte-for-byte data integrity proof.'] };
    await restored.end(); restoredConnected = false;
    await admin.query('DROP DATABASE "' + databaseName + '"'); created = false;
    report.disposableRestoreRemoved = true;
    await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    if (mismatches.length) throw Error('RESTORE_COUNT_MISMATCH');
    return { ...report, backupDirectory: directory };
  } finally {
    if (sourceConnected) await source.end();
    if (restoredConnected) await restored.end();
    try { if (created) await admin.query('DROP DATABASE "' + databaseName + '"'); } finally { await admin.end(); }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !args[0].startsWith('--pg-bin=')) {
    console.error('Usage: node --import ./scripts/register-runtime-config.mjs --import tsx scripts/resource-center-backup-rehearsal.mts --pg-bin=<PostgreSQL bin directory>');
    process.exitCode = 1;
  } else {
    rehearse(args[0].slice('--pg-bin='.length)).then(report => console.log(JSON.stringify(report, null, 2))).catch(() => {
      console.error('LOCAL_BACKUP_REHEARSAL_FAILED: check tool versions, privileges and the private backup directory.'); process.exitCode = 1;
    });
  }
}

