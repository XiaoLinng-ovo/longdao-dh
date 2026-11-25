import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import pg from 'pg';
import { verifyRelease, hashFile } from './production-artifacts.mjs';
import { auditResourceObjects } from './resource-object-audit.mts';
import { inspectRuntime } from './resource-center-release-check.mts';
import { evaluateReleaseGate } from './production-release-gate.mjs';

const root = resolve(import.meta.dirname, '..'), id = 'optional-reference-audio-20261124-v1';
const report = join(root, '.local/reports', id);
const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
const save = (name: string, value: unknown) => writeFile(join(report, name + '.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: '-c search_path=commerce,public -c default_transaction_read_only=on', max: 1 });
try {
  const release = await verifyRelease(join(root, '.local/releases', id, 'manifest.json'), { projectRoot: root });
  const applied = (await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(row => row.version);
  const missing = release.migrations.filter((m: {name: string}) => !applied.includes(m.name)).map((m: {name: string}) => m.name);
  assert.deepEqual(missing, [], 'Release schema is missing from production');
  const activeTasks = (await pool.query("SELECT id,task_type,status,progress FROM generation_tasks WHERE status IN ('queued','running') ORDER BY created_at")).rows;
  assert.ok(!activeTasks.some(row => row.status === 'running'), 'Wait for active tasks to finish before switching');
  const database = { checkedAt: new Date().toISOString(), database: (await pool.query('SELECT current_database() AS name')).rows[0].name,
    releaseMigrations: release.migrations.length, appliedMigrations: applied.length, missing, writes: 0,
    migrationRequired: false, explanation: 'This patch stores optional audio states in existing JSON fields. No schema or business-data update is needed.', activeTasks };
  await save('database-check', database);
  const audit = await auditResourceObjects(pool);
  await save('storage-audit', audit);
  assert.equal(audit.status, 'passed');
  const runtime = await inspectRuntime('http://127.0.0.1:4186', id);
  assert.equal(runtime.status, 'release-matched');
  const preflight = { checkedAt: new Date().toISOString(), status: 'technical-preflight-passed', blockers: [], database, runtime,
    limits: ['Database compatibility checked against sealed release schema, not unrelated workspace migrations. Candidate workers disabled.'] };
  await save('preflight', preflight);
  const acceptance = await read(join(root, '.local/reports/workspace-20261124-v2/acceptance.json'));
  const now = Date.now();
  assert.ok(now - Date.parse(acceptance.checkedAt) < 24 * 3600000, 'Inherited unchanged-surface evidence expired');
  for (const check of acceptance.checks) {
    assert.equal(await hashFile(check.evidenceFile), check.evidenceSha256);
    const replacement = check.name === 'server-tests' ? 'server-tests.json' : check.name === 'typecheck' ? 'server-build.json'
      : ['browser-desktop', 'browser-mobile'].includes(check.name) ? 'browser-candidate/deployed-browser.json' : null;
    if (replacement) {
      check.evidenceFile = join(report, replacement);
      const evidence = await read(check.evidenceFile);
      assert.equal(evidence.status, 'passed');
      check.evidenceSha256 = await hashFile(check.evidenceFile);
    } else check.reusedUnchangedSurface = true;
  }
  acceptance.checkedAt = new Date().toISOString(); acceptance.releaseDigest = release.digest;
  acceptance.limits.push('Unchanged web, permissions, upload, storage and schema evidence reused from the active release within 24 hours; new backend and candidate browser tests executed for this patch.');
  await save('acceptance', acceptance);
  const gate = evaluateReleaseGate({ release, audit, preflight, acceptance });
  await save('gate', gate);
  assert.equal(gate.status, 'passed', JSON.stringify(gate.blockers));
  console.log(JSON.stringify({ status: gate.status, release: id, database, storage: { status: audit.status, checked: audit.checked }, runtime }));
} finally { await pool.end(); }
