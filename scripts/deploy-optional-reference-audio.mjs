import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, cp, copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRelease, verifyRelease, hashFile } from './production-artifacts.mjs';
import { atomicJson } from './public-test-site.mjs';

const root = resolve(import.meta.dirname, '..');
const id = 'optional-reference-audio-20261124-v1';
const report = join(root, '.local/reports', id);
const candidate = join(root, '.local/candidate-builds', id);
const pointerPath = join(root, '.local/production-active.json');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
export function run(name, args, env = {}) {
  const result = spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true, timeout: 240000, maxBuffer: 16 * 1024 * 1024 });
  return writeFile(join(report, name + '.json'), JSON.stringify({ checkedAt: new Date().toISOString(), command: args, status: result.status === 0 ? 'passed' : 'failed', exitCode: result.status, stdout: result.stdout, stderr: result.stderr }, null, 2), { flag: 'wx' }).then(() => {
    assert.equal(result.status, 0, name + ': ' + result.stderr + '\n' + result.stdout.slice(-3000));
    return result.stdout;
  });
}
await mkdir(report, { recursive: true });
if (process.argv[2] === 'prepare') {
  const pointer = await read(pointerPath);
  assert.equal(pointer.id, 'workspace-20261124-v2', 'Production changed; rebase deployment');
  await writeFile(join(report, 'previous-production-active.json'), JSON.stringify(pointer, null, 2), { flag: 'wx' });
  const previous = await verifyRelease(resolve(root, pointer.manifestPath), { projectRoot: root });
  await mkdir(candidate, { recursive: true });
  await run('server-build', ['node_modules/typescript/bin/tsc', '-p', 'apps/server/tsconfig.json', '--outDir', join(candidate, 'compiled-server')]);
  await cp(join(previous.directory, 'server'), join(candidate, 'server'), { recursive: true, errorOnExist: true, force: false });
  const modules = ['infrastructure/ai-providers/speech', 'infrastructure/transcript-evidence', 'modules/fission-reference', 'modules/fission-adaptation-summary', 'workers/generation'];
  for (const module of modules) for (const extension of ['.js', '.js.map', '.d.ts']) await copyFile(join(candidate, 'compiled-server', module + extension), join(candidate, 'server', module + extension));
  // Schema and web assets remain exactly those of the active release.
  const sealRoot = join(candidate, 'seal-root');
  await mkdir(join(sealRoot, 'scripts'), { recursive: true });
  await cp(join(previous.directory, 'schema'), join(sealRoot, 'apps/server/migrations/postgres'), { recursive: true });
  await copyFile(join(previous.directory, 'package-lock.json'), join(sealRoot, 'package-lock.json'));
  await copyFile(previous.webServerEntry, join(sealRoot, 'scripts/serve-public-web.mjs'));
  const release = await createRelease({ sourceServerDir: join(candidate, 'server'), sourceWebDir: previous.webDist,
    destination: join(root, '.local/releases', id), id, projectRoot: sealRoot });
  const changed = release.files.filter(file => file.path.startsWith('server/') && previous.files.find(old => old.path === file.path)?.sha256 !== file.sha256).map(file => file.path);
  assert.ok(changed.every(path => modules.some(module => path.startsWith('server/' + module + '.'))));
  await writeFile(join(report, 'scope.json'), JSON.stringify({ id, releaseDigest: release.digest, previous: previous.id, changed,
    schemaChanged: false, webChanged: false, unrelatedMigrationExcluded: '0096_persistent_enterprise_invitations.sql' }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ id, digest: release.digest, changedFiles: changed.length }));
} else if (process.argv[2] === 'tests') {
  await run('server-tests', ['--import', './scripts/register-runtime-config.mjs', '--import', 'tsx', '--test', '--test-concurrency=1',
    'tests/reference-audio-optional.test.mts', 'tests/fission-reference.test.mts', 'tests/transcript-evidence.test.mts',
    'tests/reference-analysis-latency.test.mts', 'tests/fission-adaptation-summary.test.mts',
    'tests/original-native-audio.test.mts', 'tests/original-saved-captions.test.mts',
    'tests/reference-analysis-latency.integration.test.mts', 'tests/original-native-storyboard.integration.test.mts']);
  console.log('Release regression tests passed');
} else if (process.argv[2] === 'switch') {
  const previous = await read(join(report, 'previous-production-active.json'));
  assert.deepEqual(await read(pointerPath), previous, 'Production pointer changed during preparation');
  await run('production-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4202']);
  try {
    await run('production-start', ['scripts/production-service.mjs', 'start', '--control-port=4202', '--api-port=4212', '--web-port=4182',
      '--manifest=.local/releases/' + id + '/manifest.json', '--gate=.local/reports/' + id + '/gate.json']);
    atomicJson(pointerPath, { ...previous, id, manifestPath: '.local/releases/' + id + '/manifest.json', gatePath: '.local/reports/' + id + '/gate.json', previousManifestPath: previous.manifestPath, previousPointerId: previous.id });
    console.log('Production switched to ' + id);
  } catch (error) {
    await run('rollback-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4202']).catch(() => {});
    await run('rollback-start', ['scripts/production-service.mjs', 'start', '--control-port=4202', '--api-port=4212', '--web-port=4182', '--manifest=' + previous.manifestPath, '--gate=' + previous.gatePath]);
    throw error;
  }
} else throw Error('Use prepare, tests or switch');
