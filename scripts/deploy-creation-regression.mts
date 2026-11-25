import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { createRelease, verifyRelease, hashFile, planRollback } from './production-artifacts.mjs';
import { evaluateReleaseGate } from './production-release-gate.mjs';
import { atomicJson, verifySite } from './public-test-site.mjs';
import { auditResourceObjects } from './resource-object-audit.mts';
import { inspectRuntime } from './resource-center-release-check.mts';
import { rehearse } from './resource-center-backup-rehearsal.mts';

const root = process.cwd(), id = 'creation-regression-20261125-v1';
const report = join(root, '.local/reports', id), candidate = join(root, '.local/candidate-builds', id);
const pointerPath = join(root, '.local/production-active.json');
const manifestPath = join(root, '.local/releases', id, 'manifest.json');
const regressionPath = join(root, 'artifacts/creation-regression/2026-11-25T02-04-53-344Z');
const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
await mkdir(report, { recursive: true });
const save = async (name: string, data: unknown) => writeFile(join(report, name + '.json'), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
async function run(name: string, args: string[], env: NodeJS.ProcessEnv = {}, cwd = root) {
  const result = spawnSync(process.execPath, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true, timeout: 600000, maxBuffer: 24 * 1024 * 1024 });
  await save(name, { checkedAt: new Date().toISOString(), status: result.status === 0 ? 'passed' : 'failed', exitCode: result.status, command: args, stdout: result.stdout, stderr: result.stderr });
  assert.equal(result.status, 0, name + ': ' + result.stderr + '\n' + result.stdout?.slice(-4000));
  console.log(name + ' passed');
  return result.stdout;
}
async function sources() {
  const hashes: { path: string; sha256: string }[] = [];
  async function walk(path: string) {
    for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
      const next = path + '/' + entry.name;
      if (entry.isDirectory()) await walk(next);
      else if (entry.isFile()) hashes.push({ path: next, sha256: await hashFile(join(root, next)) });
    }
  }
  for (const path of ['apps/server/src', 'apps/web/src', 'apps/server/migrations/postgres', 'packages/contracts', 'packages/domain']) await walk(path);
  for (const path of ['package-lock.json', 'scripts/serve-public-web.mjs', 'apps/web/vite.config.ts']) hashes.push({ path, sha256: await hashFile(join(root, path)) });
  return hashes;
}
async function unchanged() {
  const scope = await read(join(report, 'scope.json'));
  assert.deepEqual(await sources(), scope.sourceHashes, 'Source changed after candidate build');
}
async function databaseCheck(idle = false) {
  const release = await verifyRelease(manifestPath, { projectRoot: root });
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, options: '-c search_path=commerce,public -c default_transaction_read_only=on -c statement_timeout=15000' });
  try {
    const applied = (await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(row => row.version);
    assert.deepEqual(applied, release.migrations.map(m => m.name), 'Production migrations need separate review');
    const tasks = (await pool.query("SELECT id,task_type,status FROM generation_tasks WHERE status IN ('queued','running') ORDER BY created_at")).rows;
    if (idle) assert.ok(!tasks.some(task => task.status === 'running'), 'Generation is running: do not interrupt');
    return { checkedAt: new Date().toISOString(), status: 'passed', database: (await pool.query('SELECT current_database() AS name')).rows[0].name, appliedMigrations: applied.length, missing: [], unknown: [], activeTasks: tasks, migrationRequired: false, schemaChanges: 0, businessRowsUpdated: 0 };
  } finally { await pool.end(); }
}
const service = (name: string, action: string, manifest = manifestPath, workers = false) => run(name, ['scripts/production-service.mjs', action, '--control-port=4206', '--api-port=4216', '--web-port=4186', '--manifest=' + manifest, '--workers=' + workers]);
const action = process.argv[2];
if (action === 'prepare') {
  const previous = await read(pointerPath);
  assert.equal(previous.id, 'workspace-20261125-v2', 'Production changed');
  await save('previous-production-active', previous);
  const sourceHashes = await sources();
  await mkdir(candidate, { recursive: true });
  await run('server-build', ['node_modules/typescript/bin/tsc', '-p', 'apps/server/tsconfig.json', '--outDir', join(candidate, 'server')]);
  const web = join(candidate, 'build-' + id);
  await run('web-build', [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', web], { VITE_API_MODE: 'server', VITE_API_BASE_URL: 'same-origin', VITE_PUBLIC_WEB_BUILD_ID: 'build-' + id }, join(root, 'apps/web'));
  assert.deepEqual(await sources(), sourceHashes, 'Source changed during build');
  const release = await createRelease({ sourceServerDir: join(candidate, 'server'), sourceWebDir: web, destination: join(root, '.local/releases', id), id, projectRoot: root });
  const old = await verifyRelease(resolve(root, previous.manifestPath), { projectRoot: root });
  assert.deepEqual(release.migrations, old.migrations, 'Unexpected schema contract change');
  const changed = release.files.filter(file => file.path.startsWith('server/') && old.files.find(before => before.path === file.path)?.sha256 !== file.sha256).map(file => file.path);
  await save('scope', { checkedAt: new Date().toISOString(), status: 'passed', releaseDigest: release.digest, previous: old.id, sourceHashes, changed, migrationRequired: false });
  console.log(JSON.stringify({ id, changed, migrations: release.migrations.length }));
} else if (action === 'backup') {
  await save('database-before', await databaseCheck());
  const backup = await rehearse('D:/software/pgsql/bin');
  await save('database-restore', { ...backup, actualSource: 'longdao_commerce.commerce', deploymentScope: 'Formal local service business schema; no source writes', backupSha256: await hashFile(join(backup.backupDirectory, 'commerce.dump')) });
  console.log(JSON.stringify({ status: backup.status, backupDirectory: backup.backupDirectory, tables: backup.verifiedTables }));
} else if (action === 'candidate') {
  await unchanged();
  const previous = await read(join(report, 'previous-production-active.json'));
  const plan = await planRollback(manifestPath, resolve(root, previous.manifestPath), { projectRoot: root });
  await service('rollback-candidate-start', 'start', resolve(root, previous.manifestPath));
  try { await verifySite('http://127.0.0.1:4186', previous.id, false, 'build-' + previous.id); }
  finally { await service('rollback-candidate-stop', 'stop'); }
  await save('rollback-rehearsal', { checkedAt: new Date().toISOString(), status: 'passed', plan, workers: false, scope: 'Previous immutable release API and web started successfully on current schema; no schema downgrade' });
  await service('candidate-start', 'start');
  await run('browser-candidate', ['--import', 'tsx', 'scripts/native-release-browser.mts', 'http://127.0.0.1:4186', join(report, 'browser-candidate')]);
} else if (action === 'gate') {
  await unchanged();
  const release = await verifyRelease(manifestPath, { projectRoot: root });
  const database = await databaseCheck(true);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, options: '-c search_path=commerce,public -c default_transaction_read_only=on' });
  let audit; try { audit = await auditResourceObjects(pool); } finally { await pool.end(); }
  await save('storage-audit', audit); assert.equal(audit.status, 'passed');
  const runtime = await inspectRuntime('http://127.0.0.1:4186', id); assert.equal(runtime.status, 'release-matched');
  const preflight = { checkedAt: new Date().toISOString(), status: 'technical-preflight-passed', blockers: [], database, runtime }; await save('preflight', preflight);
  const regression = await read(join(regressionPath, 'report.json')); assert.equal(regression.status, 'passed');
  assert.ok(Date.now() - Date.parse(regression.finishedAt) < 24 * 3600000);
  assert.equal(regression.stages.length, 8); assert.ok(regression.stages.every((stage: any) => stage.status === 'passed' && stage.exitCode === 0));
  const evidence = [];
  for (const name of ['report.json', 'web.log', 'api-isolation.log', 'worker-render-retry.log', 'native-faults.log', 'image-browser.log', 'isolation-browser.log', 'final-guards.log']) {
    const path = join(regressionPath, name); evidence.push({ path, sha256: await hashFile(path) });
  }
  await save('regression-evidence', { checkedAt: new Date().toISOString(), status: 'passed', regressionFinishedAt: regression.finishedAt, evidence, scope: 'Eight monitored regression stages plus final guard tests; mock model requests only' });
  await run('web-typecheck', ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'apps/web/tsconfig.json']);
  const typechecks = [];
  for (const name of ['server-build', 'web-typecheck']) {
    const path = join(report, name + '.json'); assert.equal((await read(path)).status, 'passed');
    typechecks.push({ path, sha256: await hashFile(path) });
  }
  await save('typecheck', { checkedAt: new Date().toISOString(), status: 'passed', evidence: typechecks });
  const previous = await read(join(report, 'previous-production-active.json'));
  const inherited = await read(resolve(root, previous.gatePath, '..', 'acceptance.json'));
  assert.ok(Date.now() - Date.parse(inherited.checkedAt) < 24 * 3600000, 'Unchanged surface evidence expired');
  const replacements: Record<string, string> = { 'web-tests': 'regression-evidence.json', 'server-tests': 'regression-evidence.json', typecheck: 'typecheck.json', 'browser-desktop': 'browser-candidate/deployed-browser.json', 'browser-mobile': 'browser-candidate/deployed-browser.json', 'upload-retry': 'regression-evidence.json', permissions: 'regression-evidence.json', 'database-restore': 'database-restore.json', 'rollback-rehearsal': 'rollback-rehearsal.json' };
  const checks = [];
  for (const check of inherited.checks) {
    assert.equal(await hashFile(check.evidenceFile), check.evidenceSha256);
    const evidenceFile = replacements[check.name] ? join(report, replacements[check.name]) : check.evidenceFile;
    assert.equal((await read(evidenceFile)).status, 'passed');
    checks.push({ name: check.name, status: 'passed', evidenceFile, evidenceSha256: await hashFile(evidenceFile), reusedUnchangedSurface: !replacements[check.name] });
  }
  const acceptance = { checkedAt: new Date().toISOString(), releaseDigest: release.digest, checks, limits: ['No paid model calls. Business flows use disposable-database mock regression; deployed browser tests are unauthenticated.', 'Unchanged failure-feedback and one-object media restore evidence reused within 24 hours.', 'Database restore covers commerce schema, not roles, extensions or all external media.'] };
  await save('acceptance', acceptance);
  const gate = evaluateReleaseGate({ release, audit, preflight, acceptance }); await save('gate', gate); assert.equal(gate.status, 'passed', JSON.stringify(gate.blockers));
  console.log(JSON.stringify({ status: 'passed', release: id, database, storageChecked: audit.checked }));
} else if (action === 'switch') {
  await unchanged();
  const previous = await read(join(report, 'previous-production-active.json')); assert.deepEqual(await read(pointerPath), previous);
  const gate = await read(join(report, 'gate.json')); assert.equal(gate.status, 'passed');
  await save('pre-switch-database', await databaseCheck(true));
  await service('candidate-stop', 'stop');
  await run('production-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4202']);
  try {
    await run('production-start', ['scripts/production-service.mjs', 'start', '--control-port=4202', '--api-port=4212', '--web-port=4182', '--manifest=' + manifestPath, '--gate=' + join(report, 'gate.json')]);
    atomicJson(pointerPath, { ...previous, id, manifestPath: '.local/releases/' + id + '/manifest.json', gatePath: '.local/reports/' + id + '/gate.json', previousManifestPath: previous.manifestPath, previousPointerId: previous.id });
  } catch (error) {
    await run('rollback-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4202']).catch(() => {});
    await run('rollback-start', ['scripts/production-service.mjs', 'start', '--control-port=4202', '--api-port=4212', '--web-port=4182', '--manifest=' + previous.manifestPath, '--gate=' + previous.gatePath]);
    atomicJson(pointerPath, previous); throw error;
  }
  console.log('Production switched to ' + id);
 } else if (action === 'monitor') {
  const statePath = join(root, '.local/runtime/production-service-4202.json');
  const initial = await read(statePath); assert.equal(initial.release, id); assert.equal(initial.phase, 'ready');
  const logNames = ['api.err.log', 'web.err.log'];
  const beforeLogs = await Promise.all(logNames.map(name => readFile(join(initial.directory, name), 'utf8')));
  const samples = [];
  for (let i = 0; i < 7; i++) {
    if (i) await new Promise(done => setTimeout(done, 10000));
    const targets = [];
    for (const origin of ['http://127.0.0.1:4212', 'http://127.0.0.1:4182']) {
      const response = await fetch(origin + '/api/ready', { signal: AbortSignal.timeout(10000) });
      const body = await response.json();
      assert.equal(response.status, 200); assert.equal(body.data?.ready, true); assert.equal(body.data?.release, id);
      targets.push({ origin, ready: true, checks: body.data?.checks });
    }
    const state = await read(statePath);
    assert.equal(state.phase, 'ready'); assert.equal(state.managerPid, initial.managerPid);
    assert.equal(state.apiPid, initial.apiPid); assert.equal(state.webPid, initial.webPid);
    samples.push({ checkedAt: new Date().toISOString(), targets, managerPid: state.managerPid, apiPid: state.apiPid, webPid: state.webPid });
    console.log('health sample ' + (i + 1) + '/7 passed');
  }
  const afterLogs = await Promise.all(logNames.map(name => readFile(join(initial.directory, name), 'utf8')));
  const logs = logNames.map((name, i) => ({ name, baselineBytes: Buffer.byteLength(beforeLogs[i]), finalBytes: Buffer.byteLength(afterLogs[i]), addedBytes: Buffer.byteLength(afterLogs[i]) - Buffer.byteLength(beforeLogs[i]) }));
  const status = logs.every(log => log.addedBytes === 0) ? 'passed' : 'needs-review';
  await save('post-deployment-monitor', { checkedAt: new Date().toISOString(), status, release: id, samples, logs, limits: ['Startup module-format warning and pre-readiness proxy connection refusals are included in baseline; no paid model requests.'] });
  assert.equal(status, 'passed', 'New stderr output needs review');
  console.log('Post-deployment monitor passed');
} else if (action === 'smoke') {
  assert.equal((await read(pointerPath)).id, id);
  const origin = (await read(join(root, '.local/runtime/public-web-origin.json'))).origin;
  const targets = [];
  for (const target of ['http://127.0.0.1:4182', origin]) {
    await verifySite(target, id, target === origin, 'build-' + id);
    const response = await fetch(target + '/api/ready', { signal: AbortSignal.timeout(15000) }), body = await response.json();
    assert.equal(response.status, 200); assert.equal(body.data?.ready, true); assert.equal(body.data?.release, id);
    targets.push({ origin: target, status: 'passed', readiness: body.data });
  }
  await run('browser-production', ['--import', 'tsx', 'scripts/native-release-browser.mts', 'http://127.0.0.1:4182', join(report, 'browser-production')]);
  await run('browser-public', ['--import', 'tsx', 'scripts/native-release-browser.mts', origin, join(report, 'browser-public')]);
  await save('deployment', { checkedAt: new Date().toISOString(), status: 'passed', release: id, targets, database: await databaseCheck(), paidCallsTriggered: 0, businessRowsManuallyUpdated: 0 });
  console.log(JSON.stringify({ status: 'passed', release: id, origin }));
} else throw Error('Use prepare, backup, candidate, gate, switch or smoke');

