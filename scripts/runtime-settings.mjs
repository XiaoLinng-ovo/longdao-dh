import { readFile, mkdir, writeFile, chmod, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { bootstrapPath, readBootstrap, runtimeKeys, bootstrapKeys, saveRuntimeConfig, withConfigClient } from '@longdao/runtime-config';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const option = name => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
async function stdin() { let value = ''; for await (const chunk of process.stdin) value += chunk; return value; }
async function protect(file, directory = false) {
  if (process.platform === 'win32') {
    const sid = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).match(/S-1-[0-9-]+/)?.[0];
    if (!sid) throw Error('BOOTSTRAP_PERMISSIONS_FAILED');
    execFileSync('icacls.exe', [file, '/inheritance:r', '/grant:r', '*' + sid + ':' + (directory ? '(OI)(CI)F' : 'F'), '*S-1-5-18:' + (directory ? '(OI)(CI)F' : 'F')], { windowsHide: true, stdio: 'pipe' });
  } else await chmod(file, directory ? 0o700 : 0o600);
}
async function importConfiguration() {
  const from = option('from');
  if (!from) throw Error('EXPLICIT_IMPORT_REQUIRED');
  const source = from === '-' ? JSON.parse(await stdin()) : parseEnv(await readFile(resolve(root, from), 'utf8'));
  const unknown = Object.keys(source).filter(key => !runtimeKeys.includes(key) && !bootstrapKeys.includes(key));
  if (unknown.length) throw Error('UNSUPPORTED_CONFIGURATION_KEYS: ' + unknown.join(', '));
  if (Object.values(source).some(value => typeof value !== 'string')) throw Error('CONFIGURATION_VALUES_MUST_BE_STRINGS');
  const file = bootstrapPath(root);
  let bootstrap;
  try { await access(file); bootstrap = await readBootstrap(root); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!source.DATABASE_URL || !source.SETTINGS_ENCRYPTION_KEY) throw Error('DATABASE_URL_AND_SETTINGS_ENCRYPTION_KEY_REQUIRED');
    const url = new URL(source.DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw Error('POSTGRESQL_REQUIRED');
    bootstrap = { version: 1, configEncryptionKey: randomBytes(32).toString('hex'),
      values: Object.fromEntries(bootstrapKeys.filter(key => source[key] !== undefined).map(key => [key, source[key]])) };
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await protect(dirname(file), true);
    await writeFile(file, JSON.stringify(bootstrap, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await protect(file);
    bootstrap = await readBootstrap(root);
  }
  for (const key of bootstrapKeys) {
    if (source[key] !== undefined && source[key] !== bootstrap.values[key]) throw Error('BOOTSTRAP_CONFLICT');
  }
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/migrations/run.ts'],
    { cwd: root, env: { ...process.env, ...bootstrap.values, APP_PROJECT_ROOT: root }, windowsHide: true, stdio: 'pipe' });
  const entries = Object.fromEntries(Object.entries(source).filter(([key]) => runtimeKeys.includes(key)));
  await saveRuntimeConfig(bootstrap, entries, { overwrite: false });
  console.log('Configuration imported into PostgreSQL. Existing database values were preserved. No secret values were printed.');
}
async function main() {
  if (args[0] === 'import') return importConfiguration();
  const bootstrap = await readBootstrap(root);
  if (args[0] === 'list') {
    const result = await withConfigClient(bootstrap, client => client.query('SELECT key, revision::text, updated_at FROM commerce.runtime_configuration ORDER BY key'));
    console.log(JSON.stringify(result.rows, null, 2)); return;
  }
  if (args[0] === 'set') {
    const key = option('key');
    if (!key || !runtimeKeys.includes(key)) throw Error('KNOWN_CONFIGURATION_KEY_REQUIRED');
    const value = await stdin();
    if (!value.trim() && !args.includes('--allow-empty')) throw Error('EMPTY_VALUE_REQUIRES_ALLOW_EMPTY');
    await saveRuntimeConfig(bootstrap, { [key]: value.replace(/\r?\n$/, '') });
    console.log('PostgreSQL configuration updated. Restart the service to apply the new startup snapshot.'); return;
  }
  throw Error('CONFIGURATION_ACTION_REQUIRED');
}
main().catch(error => {
  const message = String(error?.message || 'CONFIGURATION_OPERATION_FAILED');
  console.error(/^[A-Z_]+(?:: [A-Za-z0-9_ ,.<>=/-]+)?$/.test(message) ? message : 'CONFIGURATION_OPERATION_FAILED');
  process.exitCode = 1;
});
