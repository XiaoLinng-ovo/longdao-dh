import { createHash } from 'node:crypto';
import { createReadStream, constants } from 'node:fs';
import { mkdir, readdir, lstat, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute, basename, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sha = value => createHash('sha256').update(value).digest('hex');
export const RUNTIME_CONFIG_FILES = ['index.mjs', 'index.d.mts', 'keys.mjs', 'package.json'];
export const BUYIN_RUNTIME_FILES = ['scripts/buyin-browser-login.py', 'scripts/buyin-single-product-collector.py',
  'scripts/buyin_memory.py', 'scripts/check-buyin-runtime.py', 'scripts/buyin-video-download.py',
  'scripts/buyin-video-requirements.txt', '爬取抖音百应/buyin_hot_video.py'];
export const BUYIN_DESKTOP_DEPLOY_FILES = ['scripts/deploy-buyin-plugin-desktop.mjs', 'deploy/buyin-plugin-desktop/Dockerfile', 'deploy/buyin-plugin-desktop/compose.yaml'];
export async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
function inside(directory, name) {
  if (typeof name !== 'string' || !name || name.includes('\\') || name.includes(':') || name.includes('\0') || isAbsolute(name)
    || name.split('/').some(part => !part || part === '.' || part === '..')) throw Error('UNSAFE_ARTIFACT_PATH');
  const path = resolve(directory, name), rel = relative(directory, path);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('UNSAFE_ARTIFACT_PATH');
  return path;
}
async function inventory(directory, prefix = '') {
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) throw Error('ARTIFACT_DIRECTORY_REQUIRED');
  const files = [];
  for (const entry of (await readdir(directory)).sort()) {
    const name = prefix ? prefix + '/' + entry : entry, path = join(directory, entry), stat = await lstat(path);
    if (stat.isSymbolicLink()) throw Error('ARTIFACT_SYMLINK_REJECTED');
    if (/^\.env($|\.)/i.test(entry)) throw Error('ARTIFACT_SECRET_FILE_REJECTED');
    if (stat.isDirectory()) files.push(...await inventory(path, name));
    else if (stat.isFile()) files.push({ path: name, bytes: stat.size, sha256: await hashFile(path) });
    else throw Error('ARTIFACT_SPECIAL_FILE_REJECTED');
  }
  return files;
}
function checksum(manifest) {
  const { digest: _digest, ...content } = manifest;
  return sha(JSON.stringify(content));
}
async function copyTree(source, destination, expected) {
  await mkdir(destination, { recursive: true });
  for (const file of expected) {
    const from = inside(source, file.path), to = inside(destination, file.path);
    const stat = await lstat(from);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('ARTIFACT_SOURCE_CHANGED');
    await mkdir(resolve(to, '..'), { recursive: true });
    await copyFile(from, to, constants.COPYFILE_EXCL);
    if (await hashFile(to) !== file.sha256) throw Error('ARTIFACT_SOURCE_CHANGED');
  }
}
export async function createRelease({ sourceServerDir, sourceWebDir, destination, id, projectRoot, evidence = [] }) {
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/.test(id)) throw Error('INVALID_RELEASE_ID');
  const server = resolve(sourceServerDir), web = resolve(sourceWebDir), target = resolve(destination);
  for (const source of [server, web]) {
    const rel = relative(source, target);
    if (!rel || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel))) throw Error('ARTIFACT_DESTINATION_INSIDE_SOURCE');
  }
  const serverFiles = await inventory(server), webFiles = await inventory(web);
  if (!serverFiles.some(file => file.path === 'index.js') || !webFiles.some(file => file.path === 'index.html')) throw Error('ARTIFACT_ENTRY_MISSING');
  const webDist = 'web/' + basename(web);
  if (!/^[a-zA-Z0-9_-]+$/.test(basename(web))) throw Error('INVALID_WEB_BUILD_NAME');
  await mkdir(target); // Exclusive release directory; never overwrite a previous release.
  await copyTree(server, join(target, 'server'), serverFiles);
  await copyTree(web, inside(target, webDist), webFiles);
  // Keep the configuration reader immutable with the backend, not the mutable workspace link.
  await copyTree(join(projectRoot, 'packages/runtime-config'), join(target, 'node_modules/@longdao/runtime-config'),
    await inventory(join(projectRoot, 'packages/runtime-config')));
  const extras = ['package-lock.json', 'scripts/serve-public-web.mjs', ...BUYIN_RUNTIME_FILES, ...BUYIN_DESKTOP_DEPLOY_FILES];
  const migrationDir = join(projectRoot, 'apps/server/migrations/postgres');
  const migrations = await inventory(migrationDir);
  await copyTree(migrationDir, join(target, 'schema'), migrations);
  for (const name of extras) {
    const from = inside(projectRoot, name), to = inside(target, name);
    if (!(await lstat(from)).isFile() || (await lstat(from)).isSymbolicLink()) throw Error('ARTIFACT_SOURCE_INVALID');
    await mkdir(resolve(to, '..'), { recursive: true }); await copyFile(from, to, constants.COPYFILE_EXCL);
  }
  for (const [index, path] of evidence.entries()) {
    const to = join(target, 'evidence', index + '.json'); await mkdir(resolve(to, '..'), { recursive: true });
    await copyFile(path, to, constants.COPYFILE_EXCL);
  }
  const manifest = { version: 2, id, createdAt: new Date().toISOString(), nodeMajor: Number(process.versions.node.split('.')[0]),
    serverEntry: 'server/index.js', webDist, webServerEntry: 'scripts/serve-public-web.mjs',
    lockSha256: await hashFile(join(target, 'package-lock.json')), migrations: migrations.map(file => ({ name: file.path, sha256: file.sha256 })),
    evidence: evidence.map((_path, index) => 'evidence/' + index + '.json'), files: await inventory(target) };
  manifest.digest = checksum(manifest);
  await writeFile(join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return verifyRelease(join(target, 'manifest.json'), { projectRoot });
}
export async function verifyRelease(manifestPath, { projectRoot } = {}) {
  const path = resolve(manifestPath), directory = resolve(path, '..');
  if (basename(path) !== 'manifest.json' || (await lstat(path)).isSymbolicLink()) throw Error('INVALID_RELEASE_MANIFEST');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  if (manifest.version !== 2 || manifest.digest !== checksum(manifest) || !Array.isArray(manifest.files)) throw Error('RELEASE_MANIFEST_CHECKSUM_FAILED');
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/.test(manifest.id)) throw Error('INVALID_RELEASE_ID');
  const names = new Set();
  for (const file of manifest.files) {
    inside(directory, file.path);
    if (names.has(file.path) || file.path === 'manifest.json' || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 0) throw Error('INVALID_ARTIFACT_INVENTORY');
    names.add(file.path);
  }
  const actual = (await inventory(directory)).filter(file => file.path !== 'manifest.json');
  if (JSON.stringify(actual) !== JSON.stringify(manifest.files)) throw Error('ARTIFACT_CHECKSUM_FAILED');
  for (const name of [manifest.serverEntry, manifest.webDist + '/index.html', manifest.webServerEntry, 'package-lock.json']) {
    inside(directory, name); if (!names.has(name)) throw Error('ARTIFACT_ENTRY_MISSING');
  }
  if (manifest.nodeMajor !== Number(process.versions.node.split('.')[0])) throw Error('NODE_RUNTIME_MISMATCH');
  if (projectRoot && await hashFile(join(projectRoot, 'package-lock.json')) !== manifest.lockSha256) throw Error('DEPENDENCY_LOCK_MISMATCH');
  const actualMigrations = actual.filter(file => file.path.startsWith('schema/')).map(file => ({ name: file.path.slice(7), sha256: file.sha256 }));
  if (JSON.stringify(actualMigrations) !== JSON.stringify(manifest.migrations)) throw Error('RELEASE_SCHEMA_MISMATCH');
  return { ...manifest, manifestPath: path, directory, serverEntry: inside(directory, manifest.serverEntry),
    webDist: inside(directory, manifest.webDist), webServerEntry: inside(directory, manifest.webServerEntry) };
}
export async function planRollback(currentPath, previousPath, options) {
  const current = await verifyRelease(currentPath, options), previous = await verifyRelease(previousPath, options);
  if (current.id === previous.id) throw Error('ROLLBACK_REQUIRES_DIFFERENT_RELEASE');
  // No database restore or downgrade: automatic rollback is limited to an identical schema contract.
  if (JSON.stringify(current.migrations) !== JSON.stringify(previous.migrations)) throw Error('ROLLBACK_SCHEMA_REVIEW_REQUIRED');
  return { mode: 'plan-only', from: current.id, to: previous.id, manifestPath: previous.manifestPath,
    backend: previous.serverEntry, frontend: previous.webDist, databaseRestore: false, stopsProcesses: false };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, ...args] = process.argv.slice(2), options = Object.fromEntries(args.map(arg => {
    const match = /^--([a-z-]+)=(.+)$/.exec(arg); if (!match) throw Error('INVALID_ARGUMENT'); return [match[1], match[2]];
  }));
  const projectRoot = fileURLToPath(new URL('../', import.meta.url));
  try {
    let result;
    if (action === 'verify') result = await verifyRelease(options.manifest, { projectRoot });
    else if (action === 'create') result = await createRelease({ sourceServerDir: options.server, sourceWebDir: options.web,
      destination: options.destination, id: options.id, projectRoot });
    else if (action === 'rollback-plan') result = await planRollback(options.current, options.previous, { projectRoot });
    else throw Error('USE_CREATE_VERIFY_OR_ROLLBACK_PLAN');
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
