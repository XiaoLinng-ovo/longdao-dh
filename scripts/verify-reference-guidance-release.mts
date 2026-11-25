import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import { verifyRelease, hashFile } from './production-artifacts.mjs';
import { auditResourceObjects } from './resource-object-audit.mts';
import { inspectRuntime } from './resource-center-release-check.mts';
import { rehearse } from './resource-center-backup-rehearsal.mts';
import { evaluateReleaseGate } from './production-release-gate.mjs';
import { verifySite } from './public-test-site.mjs';

const root = process.cwd(), id = 'reference-guidance-20261124-v1';
const report = join(root, '.local/reports', id);
const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
const save = (name: string, value: unknown) => writeFile(join(report, name + '.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const release = await verifyRelease(join(root, '.local/releases', id, 'manifest.json'), { projectRoot: root });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000,
  options: '-c search_path=commerce,public -c default_transaction_read_only=on -c statement_timeout=15000' });
async function databaseCheck() {
  const applied = (await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(row => row.version);
  const missing = release.migrations.filter((migration: {name: string}) => !applied.includes(migration.name)).map((migration: {name: string}) => migration.name);
  const unknown = applied.filter(name => !release.migrations.some((migration: {name: string}) => migration.name === name));
  assert.deepEqual(missing, [], 'Production migrations missing');
  assert.deepEqual(unknown, [], 'Unexpected production migrations');
  const activeTasks = (await pool.query("SELECT id,task_type,status,progress FROM generation_tasks WHERE status IN ('queued','running') ORDER BY created_at")).rows;
  assert.ok(!activeTasks.some(task => task.status === 'running'), 'Active generation: defer switching, do not interrupt it');
  return { checkedAt: new Date().toISOString(), status: 'passed', database: (await pool.query('SELECT current_database() AS name')).rows[0].name,
    expectedMigrations: release.migrations.length, appliedMigrations: applied.length, missing, unknown, activeTasks,
    migrationRequired: false, schemaChanges: 0, businessRowsUpdated: 0,
    reason: 'Optional reference guidance uses existing JSON fields. No schema or historical business data rewrite is required.' };
}
try {
  if (process.argv[2] === 'database') {
    console.log(JSON.stringify(await databaseCheck()));
  } else if (process.argv[2] === 'backup') {
    const backup = await rehearse('D:/software/pgsql/bin');
    await save('database-restore', backup);
    const previousPointer = await read(join(report, 'previous-production-active.json'));
    const previous = await verifyRelease(resolve(root, previousPointer.manifestPath), { projectRoot: root });
    assert.deepEqual(release.migrations, previous.migrations);
    const sourceUrl = process.env.DATABASE_URL!, url = new URL(sourceUrl);
    const name = 'guidance_rollback_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Client({ connectionString: sourceUrl });
    await admin.connect(); let created = false;
    try {
      await admin.query('CREATE DATABASE "' + name + '"'); created = true;
      await promisify(execFile)('D:/software/pgsql/bin/pg_restore.exe', ['--exit-on-error', '--no-owner', '--no-acl', '--dbname=' + name, join(backup.backupDirectory, 'commerce.dump')], {
        windowsHide: true, timeout: 180000, env: { ...process.env, PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password) },
      });
      const restoreUrl = new URL(url); restoreUrl.pathname = '/' + name;
      process.env.DATABASE_URL = restoreUrl.toString(); process.env.ENABLE_WORKERS = 'false'; process.env.ENABLE_VIDEO_DOWNLOADS = 'false';
      const { buildApp } = await import(pathToFileURL(join(previous.serverEntry, '..', 'app.js')).href);
      const app = buildApp(); app.log.level = 'silent';
      try {
        assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
        assert.equal((await app.inject({ url: '/api/v1/generation-tasks' })).statusCode, 401);
      } finally {
        await app.close();
        await (await import(pathToFileURL(join(previous.serverEntry, '..', 'infrastructure/postgres.js')).href)).closeDatabase();
      }
      await save('rollback-rehearsal', { checkedAt: new Date().toISOString(), status: 'passed', previousRelease: previous.id,
        scope: 'Previous API runs against isolated restore of current schema; workers disabled', schemaDowngrade: false, productionWrites: 0 });
    } finally {
      process.env.DATABASE_URL = sourceUrl;
      if (created) await admin.query('DROP DATABASE "' + name + '"');
      await admin.end();
    }
    console.log(JSON.stringify({ status: 'passed', verifiedTables: backup.verifiedTables, backupDirectory: backup.backupDirectory }));
  } else if (process.argv[2] === 'gate') {
    const database = await databaseCheck(); await save('database-check', database);
    const audit = await auditResourceObjects(pool); await save('storage-audit', audit);
    assert.equal(audit.status, 'passed');
    const runtime = await inspectRuntime('http://127.0.0.1:4186', id);
    assert.equal(runtime.status, 'release-matched');
    const preflight = { checkedAt: new Date().toISOString(), status: 'technical-preflight-passed', blockers: [], database, runtime };
    await save('preflight', preflight);
    const scope = await read(join(report, 'scope.json'));
    assert.equal(scope.releaseDigest, release.digest);
    for (const source of scope.sourceHashes) assert.equal(await hashFile(resolve(root, source.path)), source.sha256, 'Source changed after release build');
    assert.equal(scope.enterpriseInvitationModuleSha256, scope.previousEnterpriseInvitationModuleSha256);
    const typechecks = await Promise.all(['server-build', 'web-typecheck'].map(async name => {
      const path = join(report, name + '.json');
      assert.equal((await read(path)).status, 'passed');
      return { name, evidenceFile: path, evidenceSha256: await hashFile(path) };
    }));
    await save('typecheck', { checkedAt: new Date().toISOString(), status: 'passed', checks: typechecks });
    const previous = await read(join(report, 'previous-production-active.json'));
    const inherited = await read(resolve(root, previous.gatePath, '..', 'acceptance.json'));
    assert.ok(Date.now() - Date.parse(inherited.checkedAt) < 24 * 3600000, 'Unchanged-surface evidence expired');
    const replacements: Record<string,string> = { 'web-tests': 'web-tests.json', 'server-tests': 'server-tests.json',
      typecheck: 'typecheck.json', 'browser-desktop': 'browser-candidate/deployed-browser.json',
      'browser-mobile': 'browser-candidate/deployed-browser.json', 'failure-feedback': 'web-tests.json',
      permissions: 'server-tests.json', 'database-restore': 'database-restore.json', 'rollback-rehearsal': 'rollback-rehearsal.json' };
    const checks = [];
    for (const check of inherited.checks) {
      assert.equal(await hashFile(check.evidenceFile), check.evidenceSha256);
      const evidenceFile = replacements[check.name] ? join(report, replacements[check.name]) : check.evidenceFile;
      const evidence = await read(evidenceFile); assert.equal(evidence.status, 'passed', check.name);
      checks.push({ name: check.name, status: 'passed', evidenceFile, evidenceSha256: await hashFile(evidenceFile), reusedUnchangedSurface: !replacements[check.name] });
    }
    const acceptance = { checkedAt: new Date().toISOString(), releaseDigest: release.digest, checks,
      limits: ['No paid model calls or historical business task retries.', 'Authenticated flows use disposable-database integration tests; deployed browser checks are unauthenticated.',
        'Unchanged upload and media restore evidence reused within 24 hours. Fresh database backup, isolated restore and previous-API rollback rehearsal completed.'] };
    await save('acceptance', acceptance);
    const gate = evaluateReleaseGate({ release, audit, preflight, acceptance }); await save('gate', gate);
    assert.equal(gate.status, 'passed', JSON.stringify(gate.blockers));
    console.log(JSON.stringify({ status: 'passed', release: id, database, storageChecked: audit.checked }));
  } else if (process.argv[2] === 'smoke') {
    const pointer = await read(join(root, '.local/production-active.json'));
    assert.equal(pointer.id, id);
    const origin = (await read(join(root, '.local/runtime/public-web-origin.json'))).origin;
    const targets = [];
    for (const target of ['http://127.0.0.1:4182', origin]) {
      await verifySite(target, id, target === origin, 'build-' + id);
      const ready = await fetch(target + '/api/ready', { signal: AbortSignal.timeout(15000) });
      const body = await ready.json();
      assert.equal(ready.status, 200); assert.equal(body.data?.ready, true); assert.equal(body.data?.release, id);
      targets.push({ origin: target, status: 'passed', release: id, build: 'build-' + id, readiness: body.data });
    }
    for (const name of ['browser-production', 'browser-public']) assert.equal((await read(join(report, name, 'deployed-browser.json'))).status, 'passed');
    const database = await databaseCheck();
    const deployment = { checkedAt: new Date().toISOString(), status: 'passed', release: id, releaseDigest: release.digest,
      previousRelease: pointer.previousPointerId, targets, database, modelCallsTriggeredByVerification: 0,
      businessRowsManuallyUpdated: 0, historicalTasksAutomaticallyRetried: 0,
      limits: ['Deployment smoke checks do not call paid models. Browser checks verify loading, authentication boundaries and responsive layout, not a paid generation.'] };
    await save('deployment', deployment);
    console.log(JSON.stringify(deployment));
  } else throw Error('Use database, backup, gate or smoke');
} finally { await pool.end(); }
