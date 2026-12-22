import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { BUYIN_RUNTIME_FILES, BUYIN_DESKTOP_DEPLOY_FILES, RUNTIME_CONFIG_FILES, createRelease, verifyRelease, planRollback } from '../scripts/production-artifacts.mjs';
import { evaluateReleaseGate, requiredAcceptance, verifyReleaseAdmission } from '../scripts/production-release-gate.mjs';

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'release-artifact-'));
  try {
    for (const path of ['server', 'build-qa/assets', 'scripts', 'apps/server/migrations/postgres']) await mkdir(join(root, path), { recursive: true });
    for (const [path, value] of Object.entries({ 'server/index.js': 'export {};', 'server/helper.js': 'export const n=1;', 'build-qa/index.html': '<h1>QA</h1>',
      'build-qa/assets/app.js': 'console.log(1)', 'scripts/serve-public-web.mjs': 'export {};', 'package-lock.json': '{"lockfileVersion":3}',
      'apps/server/migrations/postgres/0001.sql': 'SELECT 1;' })) await writeFile(join(root, path), value);
    for (const path of BUYIN_RUNTIME_FILES) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), '# fixture runtime');
    }
    for (const path of BUYIN_DESKTOP_DEPLOY_FILES) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), '# fixture deployment runtime');
    }
    await mkdir(join(root, 'packages/runtime-config'), { recursive: true });
    for (const file of RUNTIME_CONFIG_FILES) await writeFile(join(root, 'packages/runtime-config', file), file === 'package.json' ? '{"type":"module"}' : '// fixture runtime');
    const create = id => createRelease({ sourceServerDir: join(root, 'server'), sourceWebDir: join(root, 'build-qa'), destination: join(root, id), id, projectRoot: root });
    await run({ root, create });
  } finally { await rm(root, { recursive: true }); }
}
test('release copies backend, frontend, runtime and schema; refuses overwrite and detects byte changes', () => fixture(async ({ root, create }) => {
  const release = await create('release-one');
  assert.equal(await readFile(release.serverEntry, 'utf8'), 'export {};');
  assert.equal(release.files.some(file => file.path === 'schema/0001.sql'), true);
  for (const path of BUYIN_RUNTIME_FILES) assert.equal(release.files.some(file => file.path === path), true, path);
  for (const path of BUYIN_DESKTOP_DEPLOY_FILES) assert.equal(release.files.some(file => file.path === path), true, path);
  for (const file of RUNTIME_CONFIG_FILES) assert.equal(release.files.some(item => item.path === 'node_modules/@longdao/runtime-config/' + file), true);
  await assert.rejects(create('release-one'), /EEXIST/);
  await writeFile(join(root, 'release-one/web/build-qa/assets/app.js'), 'changed');
  await assert.rejects(verifyRelease(release.manifestPath, { projectRoot: root }), /CHECKSUM/);
}));
test('release refuses to omit a required collector script', () => fixture(async ({ root, create }) => {
  await rm(join(root, 'scripts/buyin-browser-login.py'));
  await assert.rejects(create('release-missing-collector'), /ENOENT/);
}));
for (const name of ['buyin_memory.py', 'buyin-video-download.py', 'buyin-video-requirements.txt']) {
  test('release refuses to omit ' + name, () => fixture(async ({ root, create }) => {
    await rm(join(root, 'scripts', name));
    await assert.rejects(create('release-missing-buyin-runtime'), /ENOENT/);
  }));
}
test('rejects extra files, secret files, path traversal and a changed environment lock', () => fixture(async ({ root, create }) => {
  const release = await create('release-two');
  const path = join(root, 'release-two/unlisted.txt'); await writeFile(path, 'extra');
  await assert.rejects(verifyRelease(release.manifestPath), /CHECKSUM/); await rm(path);
  const original = JSON.parse(await readFile(release.manifestPath, 'utf8'));
  const modified = { ...original, serverEntry: '../escape.js' }; delete modified.digest;
  modified.digest = createHash('sha256').update(JSON.stringify(modified)).digest('hex');
  await writeFile(release.manifestPath, JSON.stringify(modified));
  await assert.rejects(verifyRelease(release.manifestPath), /UNSAFE_ARTIFACT_PATH/);
  await writeFile(release.manifestPath, JSON.stringify(original));
  await writeFile(join(root, 'package-lock.json'), '{}'); await assert.rejects(verifyRelease(release.manifestPath, { projectRoot: root }), /DEPENDENCY_LOCK/);
  await writeFile(join(root, 'server/.env'), 'SECRET'); await assert.rejects(create('release-secret'), /SECRET_FILE/);
}));
test('rejects directory links rather than copying files outside a release', () => fixture(async ({ root, create }) => {
  await mkdir(join(root, 'elsewhere')); await writeFile(join(root, 'elsewhere/private.txt'), 'private');
  await symlink(join(root, 'elsewhere'), join(root, 'server/linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(create('release-linked'), /SYMLINK/);
}));
test('rollback selects both backend and frontend and fails closed on schema drift', () => fixture(async ({ root, create }) => {
  const previous = await create('release-old'), current = await create('release-new');
  const plan = await planRollback(current.manifestPath, previous.manifestPath, { projectRoot: root });
  assert.equal(plan.backend, previous.serverEntry); assert.equal(plan.frontend, previous.webDist); assert.equal(plan.databaseRestore, false);
  await writeFile(join(root, 'apps/server/migrations/postgres/0002.sql'), 'SELECT 2;'); const newer = await create('release-schema');
  await assert.rejects(planRollback(newer.manifestPath, previous.manifestPath, { projectRoot: root }), /SCHEMA_REVIEW/);
}));
function evidence() {
  const now = Date.now(), checkedAt = new Date(now).toISOString();
  return { now, input: { release: { version: 2, id: 'release-qa', digest: 'a'.repeat(64) },
    audit: { complete: true, eligible: 1, checked: 1, checkedAt, results: [{ assetId:'00000000-0000-4000-8000-000000000001',status: 'present' }] },
    preflight: { status: 'technical-preflight-passed', checkedAt, blockers: [], runtime: { release: 'release-qa' } },
    acceptance: { checkedAt, releaseDigest: 'a'.repeat(64), checks: requiredAcceptance.map(name => ({ name, status: 'passed', evidenceSha256: 'b'.repeat(64) })) } } };
}
test('gate requires a complete healthy audit and every artifact-bound acceptance check', () => {
  const { input, now } = evidence(); assert.equal(evaluateReleaseGate(input, now).status, 'passed');
  input.audit.results[0].status = 'missing'; input.acceptance.checks = input.acceptance.checks.filter(check => check.name !== 'media-restore');
  const result = evaluateReleaseGate(input, now); assert.equal(result.status, 'blocked');
  assert.ok(result.blockers.includes('STORAGE_OBJECTS_NOT_HEALTHY')); assert.ok(result.blockers.includes('ACCEPTANCE_REQUIRED:media-restore'));
  assert.equal(result.deploymentPerformed, false);
});
test('gate rejects stale, duplicate or mismatched candidate evidence', () => {
  const { input, now } = evidence(); input.acceptance.releaseDigest = 'c'.repeat(64);
  input.acceptance.checks.push(input.acceptance.checks[0]); input.preflight.runtime.release = 'other';
  const result = evaluateReleaseGate(input, now + 25 * 3600000);
  assert.ok(result.blockers.includes('ACCEPTANCE_NOT_BOUND_TO_ARTIFACT')); assert.ok(result.blockers.includes('ACCEPTANCE_REQUIRED:web-tests'));
  assert.ok(result.blockers.includes('CANDIDATE_RUNTIME_RELEASE_MISMATCH')); assert.ok(result.blockers.includes('FULL_STORAGE_AUDIT_REQUIRED'));
});
test('gate rejects duplicate storage rows instead of certifying a partial audit',()=>{
  const {input,now}=evidence();input.audit.eligible=2;input.audit.checked=2;input.audit.results.push(input.audit.results[0]);
  assert.ok(evaluateReleaseGate(input,now).blockers.includes('STORAGE_OBJECTS_NOT_HEALTHY'));
});
test('production worker admission requires a passed gate bound to the exact release',()=>fixture(async({root})=>{
  const {input,now}=evidence(),report=evaluateReleaseGate(input,now),file=join(root,'gate.json');await writeFile(file,JSON.stringify(report));
  assert.equal((await verifyReleaseAdmission(input.release,file)).status,'passed');
  await assert.rejects(verifyReleaseAdmission(input.release),/MATCHING_RELEASE_GATE/);
  await assert.rejects(verifyReleaseAdmission({...input.release,digest:'c'.repeat(64)},file),/MATCHING_RELEASE_GATE/);
  await writeFile(file,JSON.stringify({...report,status:'blocked'}));await assert.rejects(verifyReleaseAdmission(input.release,file),/MATCHING_RELEASE_GATE/);
}));
