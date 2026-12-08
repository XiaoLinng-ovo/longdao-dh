import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, cp, copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { createRelease, verifyRelease } from './production-artifacts.mjs';
import { atomicJson } from './public-test-site.mjs';

const root = resolve(import.meta.dirname, '..');
const id = 'enterprise-invites-asr-20261124-v1';
const report = join(root, '.local/reports', id);
const candidate = join(root, '.local/candidate-builds', id);
const pointerPath = join(root, '.local/production-active.json');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
await mkdir(report, { recursive: true });
async function run(name, args, env = {}) {
  const result = spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true, timeout: 360000, maxBuffer: 20 * 1024 * 1024 });
  await writeFile(join(report, name + '.json'), JSON.stringify({ checkedAt: new Date().toISOString(), command: args, status: result.status === 0 ? 'passed' : 'failed', exitCode: result.status, stdout: result.stdout, stderr: result.stderr }, null, 2), { flag: 'wx' });
  assert.equal(result.status, 0, name + ': ' + result.stderr + '\n' + result.stdout.slice(-3500));
  return result.stdout;
}
if (process.argv[2] === 'prepare') {
  const pointer = await read(pointerPath);
  assert.equal(pointer.id, 'optional-reference-audio-20261124-v1');
  await writeFile(join(report, 'previous-production-active.json'), JSON.stringify(pointer, null, 2), { flag: 'wx' });
  const previous = await verifyRelease(resolve(root, pointer.manifestPath), { projectRoot: root });
  await mkdir(candidate, { recursive: true });
  await run('server-build', ['node_modules/typescript/bin/tsc', '-p', 'apps/server/tsconfig.json', '--outDir', join(candidate, 'compiled-server')]);
  await cp(join(previous.directory, 'server'), join(candidate, 'server'), { recursive: true, errorOnExist: true, force: false });
  for (const extension of ['.js', '.js.map', '.d.ts']) await copyFile(join(candidate, 'compiled-server/modules/enterprise' + extension), join(candidate, 'server/modules/enterprise' + extension));
  const release = await createRelease({ sourceServerDir: join(candidate, 'server'), sourceWebDir: join(root, '.local/candidate-builds/enterprise-invites-20261124-v1/build-enterprise-invites-20261124-v1'), destination: join(root, '.local/releases', id), id, projectRoot: root });
  const changed = release.files.filter(file => file.path.startsWith('server/') && previous.files.find(old => old.path === file.path)?.sha256 !== file.sha256).map(file => file.path);
  assert.ok(changed.every(path => path.startsWith('server/modules/enterprise.')));
  assert.equal(release.migrations.length, 96);
  await writeFile(join(report, 'scope.json'), JSON.stringify({ id, releaseDigest: release.digest, previous: previous.id, changed, migration: '0096_persistent_enterprise_invitations.sql', asrPreserved: true }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ id, digest: release.digest, changed }));
} else if (process.argv[2] === 'tests') {
  await run('server-tests', ['--import', './scripts/register-runtime-config.mjs', '--import', 'tsx', '--test', '--test-concurrency=1', 'tests/enterprise-invitations.integration.test.mts', 'tests/enterprise-tenancy.integration.test.mts', 'tests/reference-audio-optional.test.mts', 'tests/fission-reference.test.mts', 'tests/transcript-evidence.test.mts']);
  console.log('Invitation and ASR regressions passed');
} else if (process.argv[2] === 'browser') {
  const release = await verifyRelease(join(root, '.local/releases', id, 'manifest.json'), { projectRoot: root });
  const server = spawn(process.execPath, ['scripts/serve-public-web.mjs'], { cwd: root, env: { ...process.env, PUBLIC_WEB_DIST: release.webDist, PUBLIC_WEB_PORT: '5173', PUBLIC_API_TARGET: 'http://127.0.0.1:4216' }, windowsHide: true, stdio: 'ignore' });
  try {
    for (let i = 0; i < 40; i++) {
      await new Promise(done => setTimeout(done, 250));
      if (server.exitCode !== null) throw Error('Invitation test static server exited');
      try { if ((await fetch('http://127.0.0.1:5173')).ok) break; } catch {}
    }
    await run('invitation-browser', ['--import', './scripts/register-runtime-config.mjs', '--import', 'tsx', 'tests/enterprise-invitations.browser.mts']);
  } finally {
    if (server.exitCode === null) { const exited = new Promise(done => server.once('exit', done)); server.kill(); await exited; }
  }
  console.log('Invitation desktop/mobile browser flow passed');
} else if (process.argv[2] === 'switch') {
  const previous = await read(join(report, 'previous-production-active.json'));
  assert.deepEqual(await read(pointerPath), previous, 'Production pointer changed');
  await run('production-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4202']);
  try {
    await run('production-start', ['scripts/production-service.mjs', 'start', '--control-port=4202', '--api-port=4212', '--web-port=4182', '--manifest=.local/releases/' + id + '/manifest.json', '--gate=.local/reports/' + id + '/gate.json']);
    atomicJson(pointerPath, { ...previous, id, manifestPath: '.local/releases/' + id + '/manifest.json', gatePath: '.local/reports/' + id + '/gate.json', previousManifestPath: previous.manifestPath, previousPointerId: previous.id });
  } catch (error) {
    await run('rollback-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4202']).catch(() => {});
    await run('rollback-start', ['scripts/production-service.mjs', 'start', '--control-port=4202', '--api-port=4212', '--web-port=4182', '--manifest=' + previous.manifestPath, '--gate=' + previous.gatePath]);
    throw error;
  }
  console.log('Production switched to ' + id);
} else throw Error('Use prepare, tests, browser or switch');
