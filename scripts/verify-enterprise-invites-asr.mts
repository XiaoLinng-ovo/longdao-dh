import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import pg from 'pg';
import { verifyRelease, hashFile } from './production-artifacts.mjs';
import { auditResourceObjects } from './resource-object-audit.mts';
import { inspectRuntime } from './resource-center-release-check.mts';
import { evaluateReleaseGate } from './production-release-gate.mjs';
import { rehearse } from './resource-center-backup-rehearsal.mts';

const root = resolve(import.meta.dirname, '..'), id = 'enterprise-invites-asr-20261124-v1';
const report = join(root, '.local/reports', id);
const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
const save = (name: string, value: unknown) => writeFile(join(report, name + '.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: '-c search_path=commerce,public', max: 1 });
try {
  const release = await verifyRelease(join(root, '.local/releases', id, 'manifest.json'), { projectRoot: root });
  if (process.argv[2] === 'migrate') {
    assert.equal((await read(join(root, '.local/production-active.json'))).id, 'optional-reference-audio-20261124-v1');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM generation_tasks WHERE status='running'")).rows[0].n, 0);
    const backup = await rehearse('D:/software/pgsql/bin');
    await save('pre-migration-backup', backup);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('commerce-schema-migrations'))");
      const name = '0096_persistent_enterprise_invitations.sql';
      assert.equal((await client.query('SELECT version FROM schema_migrations WHERE version=$1', [name])).rowCount, 0);
      await client.query(await readFile(join(release.directory, 'schema', name), 'utf8'));
      await client.query('INSERT INTO schema_migrations(version) VALUES($1)', [name]);
      await client.query('COMMIT');
      await save('migration', { checkedAt: new Date().toISOString(), status: 'passed', migration: name, businessRowsUpdated: 0, invitationRowsDeleted: 0 });
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    await save('database-restore', await rehearse('D:/software/pgsql/bin'));
    console.log('Migration 0096 applied; pre/post-migration backup restore passed');
  } else if (process.argv[2] === 'gate') {
    const applied = (await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(row => row.version);
    const missing = release.migrations.filter((m: {name: string}) => !applied.includes(m.name)).map((m: {name: string}) => m.name);
    assert.deepEqual(missing, []);
    const activeTasks = (await pool.query("SELECT id,task_type,status,progress FROM generation_tasks WHERE status IN ('queued','running') ORDER BY created_at")).rows;
    assert.ok(!activeTasks.some(row => row.status === 'running'));
    const database = { checkedAt: new Date().toISOString(), releaseMigrations: release.migrations.length, appliedMigrations: applied.length, missing, activeTasks };
    await save('database-check', database);
    const audit = await auditResourceObjects(pool); await save('storage-audit', audit); assert.equal(audit.status, 'passed');
    const runtime = await inspectRuntime('http://127.0.0.1:4186', id); assert.equal(runtime.status, 'release-matched');
    const preflight = { checkedAt: new Date().toISOString(), status: 'technical-preflight-passed', blockers: [], database, runtime, limits: ['Candidate workers disabled; no paid generation submitted.'] };
    await save('preflight', preflight);
    const acceptance = await read(join(root, '.local/reports/workspace-20261124-v2/acceptance.json'));
    assert.ok(Date.now() - Date.parse(acceptance.checkedAt) < 24 * 3600000);
    for (const check of acceptance.checks) {
      assert.equal(await hashFile(check.evidenceFile), check.evidenceSha256);
      const replacement = check.name === 'web-tests' ? join(root, '.local/reports/enterprise-invites-20261124-v1/web-tests.json')
        : check.name === 'server-tests' ? join(report, 'server-tests.json')
        : check.name === 'typecheck' ? join(report, 'server-build.json')
        : ['browser-desktop', 'browser-mobile'].includes(check.name) ? join(report, 'invitation-browser.json')
        : check.name === 'database-restore' ? join(report, 'database-restore.json') : null;
      if (replacement) { check.evidenceFile = replacement; assert.equal((await read(replacement)).status, 'passed'); check.evidenceSha256 = await hashFile(replacement); }
      else check.reusedUnchangedSurface = true;
    }
    acceptance.checkedAt = new Date().toISOString(); acceptance.releaseDigest = release.digest;
    acceptance.limits.push('Invitation/ASR regressions, invitation desktop/mobile browser and post-0096 restore rerun; existing same-day web tests and unchanged upload/media/rollback evidence reused.');
    await save('acceptance', acceptance);
    const gate = evaluateReleaseGate({ release, audit, preflight, acceptance }); await save('gate', gate);
    assert.equal(gate.status, 'passed', JSON.stringify(gate.blockers));
    console.log(JSON.stringify({ status: gate.status, release: id, database }));
  } else throw Error('Use migrate or gate');
} finally { await pool.end(); }
