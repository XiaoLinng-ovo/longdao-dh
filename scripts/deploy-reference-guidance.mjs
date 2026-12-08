import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, cp, copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRelease, verifyRelease, hashFile } from './production-artifacts.mjs';
import { atomicJson } from './public-test-site.mjs';

const root = resolve(import.meta.dirname, '..');
const id = 'reference-guidance-20261124-v1';
const report = join(root, '.local/reports', id);
const candidate = join(root, '.local/candidate-builds', id);
const pointerPath = join(root, '.local/production-active.json');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const save = (name, data) => writeFile(join(report, name + '.json'), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
const modules = ['infrastructure/reference-guidance', 'infrastructure/original-plan',
  'infrastructure/ai-providers/prompt-builder', 'modules/fission-reference',
  'modules/fission-adaptation-summary', 'modules/fission-original', 'modules/fission-batches', 'workers/generation'];
await mkdir(report, { recursive: true });
async function run(name, args, env = {}, cwd = root) {
  const result = spawnSync(process.execPath, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true, timeout: 360000, maxBuffer: 24 * 1024 * 1024 });
  await save(name, { checkedAt: new Date().toISOString(), command: args, status: result.status === 0 ? 'passed' : 'failed', exitCode: result.status, stdout: result.stdout, stderr: result.stderr });
  assert.equal(result.status, 0, name + ': ' + result.stderr + '\n' + result.stdout.slice(-5000));
  return result.stdout;
}
if (process.argv[2] === 'prepare') {
  const pointer = await read(pointerPath);
  assert.equal(pointer.id, 'enterprise-invites-asr-20261124-v1', 'Production changed; rebase before deploying');
  await save('previous-production-active', pointer);
  const previous = await verifyRelease(resolve(root, pointer.manifestPath), { projectRoot: root });
  const sources = modules.map(module => 'apps/server/src/' + module + '.ts').concat([
    'apps/web/src/pages/content-fission/FissionStageActivity.tsx', 'apps/web/src/services/fission-batch-api.ts']);
  const sourceHashes = await Promise.all(sources.map(async path => ({ path, sha256: await hashFile(join(root, path)) })));
  await mkdir(candidate, { recursive: true });
  await run('server-build', ['node_modules/typescript/bin/tsc', '-p', 'apps/server/tsconfig.json', '--outDir', join(candidate, 'compiled-server')]);
  await cp(join(previous.directory, 'server'), join(candidate, 'server'), { recursive: true, errorOnExist: true, force: false });
  for (const module of modules) for (const extension of ['.js', '.js.map', '.d.ts']) {
    await copyFile(join(candidate, 'compiled-server', module + extension), join(candidate, 'server', module + extension));
  }
  const web = join(candidate, 'build-' + id);
  await run('web-build', [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', web], {
    VITE_API_MODE: 'server', VITE_API_BASE_URL: 'same-origin', VITE_PUBLIC_WEB_BUILD_ID: 'build-' + id,
  }, join(root, 'apps/web'));
  for (const source of sourceHashes) assert.equal(await hashFile(join(root, source.path)), source.sha256, 'Source changed during build');
  const sealRoot = join(candidate, 'seal-root');
  await mkdir(join(sealRoot, 'scripts'), { recursive: true });
  await cp(join(previous.directory, 'schema'), join(sealRoot, 'apps/server/migrations/postgres'), { recursive: true });
  await copyFile(join(previous.directory, 'package-lock.json'), join(sealRoot, 'package-lock.json'));
  await copyFile(previous.webServerEntry, join(sealRoot, 'scripts/serve-public-web.mjs'));
  const release = await createRelease({ sourceServerDir: join(candidate, 'server'), sourceWebDir: web,
    destination: join(root, '.local/releases', id), id, projectRoot: sealRoot });
  const changed = release.files.filter(file => file.path.startsWith('server/') && previous.files.find(old => old.path === file.path)?.sha256 !== file.sha256).map(file => file.path);
  assert.ok(changed.every(path => modules.some(module => path.startsWith('server/' + module + '.'))));
  assert.deepEqual(release.migrations, previous.migrations, 'Unexpected schema change');
  await save('scope', { checkedAt: new Date().toISOString(), status: 'passed', id, releaseDigest: release.digest,
    previous: previous.id, changed, sourceHashes, schemaChanged: false, migrationRequired: false,
    previousEnterpriseInvitationModuleSha256: await hashFile(join(previous.directory, 'server/modules/enterprise.js')),
    enterpriseInvitationModuleSha256: await hashFile(join(release.directory, 'server/modules/enterprise.js')) });
  console.log(JSON.stringify({ id, digest: release.digest, changedFiles: changed.length, migrations: release.migrations.length }));
} else if (process.argv[2] === 'tests') {
  await run('server-tests', ['--import', './scripts/register-runtime-config.mjs', '--import', 'tsx', '--test', '--test-concurrency=1',
    'tests/reference-guidance.test.mts', 'tests/reference-guidance.integration.test.mts',
    'tests/reference-audio-optional.test.mts', 'tests/fission-reference.test.mts',
    'tests/reference-analysis-latency.integration.test.mts', 'tests/fission-batches.integration.test.mts',
    'tests/ai-original.test.mts', 'tests/original-plans.test.mts', 'tests/original-adaptation.test.mts',
    'tests/original-native-storyboard.integration.test.mts', 'tests/original-native-workflow.mock.test.mts',
    'tests/original-shot-retry.integration.test.mts', 'tests/generation-execution-recovery.integration.test.mts',
    'tests/fission-adaptation-summary.test.mts', 'tests/enterprise-invitations.integration.test.mts']);
  await run('web-tests', ['node_modules/vitest/vitest.mjs', '--run', '--root', 'apps/web',
    'src/pages/content-fission/FissionStageActivity.test.tsx', 'src/pages/content-fission/FissionCreativeWorkspace.test.tsx',
    'src/pages/content-fission/FissionBatchProgress.test.tsx', 'src/services/fission-batch-api.test.ts',
    'src/pages/content-fission/ContentFissionPage.real.test.tsx']);
  await run('web-typecheck', ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'apps/web/tsconfig.json']);
  console.log('Reference guidance, saved storyboard, retry, native media and invitation tests passed');
} else if (process.argv[2] === 'switch') {
  const previous = await read(join(report, 'previous-production-active.json'));
  assert.deepEqual(await read(pointerPath), previous, 'Production pointer changed');
  await run('pre-switch-database', ['--import', './scripts/register-runtime-config.mjs', '--import', 'tsx', 'scripts/verify-reference-guidance-release.mts', 'database']);
  await run('candidate-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4206']);
  await run('production-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4202']);
  try {
    await run('production-start', ['scripts/production-service.mjs', 'start', '--control-port=4202', '--api-port=4212', '--web-port=4182',
      '--manifest=.local/releases/' + id + '/manifest.json', '--gate=.local/reports/' + id + '/gate.json']);
    atomicJson(pointerPath, { ...previous, id, manifestPath: '.local/releases/' + id + '/manifest.json',
      gatePath: '.local/reports/' + id + '/gate.json', previousManifestPath: previous.manifestPath, previousPointerId: previous.id });
    console.log('Production switched to ' + id);
  } catch (error) {
    await run('rollback-stop', ['scripts/production-service.mjs', 'stop', '--control-port=4202']).catch(() => {});
    await run('rollback-start', ['scripts/production-service.mjs', 'start', '--control-port=4202', '--api-port=4212', '--web-port=4182',
      '--manifest=' + previous.manifestPath, '--gate=' + previous.gatePath]);
    throw error;
  }
} else throw Error('Use prepare, tests or switch');
