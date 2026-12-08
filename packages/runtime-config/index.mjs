import { readFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import pg from 'pg';
import { runtimeKeys, bootstrapKeys } from './keys.mjs';
export { runtimeKeys, bootstrapKeys };

export function bootstrapPath(root, environment = process.env) {
  return resolve(environment.APP_BOOTSTRAP_FILE || join(root, '.local/bootstrap/connection.json'));
}
export async function readBootstrap(root, environment = process.env) {
  let value;
  try {
    const file = bootstrapPath(root, environment);
    const info = await stat(file);
    if (process.platform !== 'win32' && (info.mode & 0o077)) throw Error();
    value = JSON.parse(await readFile(file, 'utf8'));
    const url = new URL(value.values?.DATABASE_URL);
    if (value.version !== 1 || !value.values.SETTINGS_ENCRYPTION_KEY?.trim() || !['postgres:', 'postgresql:'].includes(url.protocol)
      || !/^[a-f0-9]{64}$/.test(value.configEncryptionKey)) throw Error();
    if (Object.keys(value.values).some(key => !bootstrapKeys.includes(key))) throw Error();
    if (Object.values(value.values).some(item => typeof item !== 'string')) throw Error();
  } catch { throw Error('BOOTSTRAP_UNAVAILABLE: configure the protected PostgreSQL bootstrap file'); }
  return value;
}
export async function loadBootstrap(root, environment = process.env) {
  const bootstrap = await readBootstrap(root, environment);
  for (const key of bootstrapKeys) {
    delete environment[key];
    if (bootstrap.values[key] !== undefined) environment[key] = bootstrap.values[key];
  }
  return bootstrap;
}
export function encryptValue(key, value, master) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(master, 'hex'), iv);
  cipher.setAAD(Buffer.from(key));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { version: 1, iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}
export function decryptValue(key, value, master) {
  try {
    if (value.version !== 1) throw Error();
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(master, 'hex'), Buffer.from(value.iv, 'base64'));
    decipher.setAAD(Buffer.from(key));
    decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(value.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  } catch { throw Error('RUNTIME_CONFIGURATION_DECRYPTION_FAILED'); }
}
export async function withConfigClient(bootstrap, callback) {
  const client = new pg.Client({ connectionString: bootstrap.values.DATABASE_URL,
    ssl: bootstrap.values.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : undefined,
    connectionTimeoutMillis: 10000, statement_timeout: 15000 });
  try {
    await client.connect();
    return await callback(client);
  } catch (error) {
    if (/^RUNTIME_CONFIGURATION_/.test(error?.message || '')) throw error;
    throw Error('RUNTIME_CONFIGURATION_DATABASE_UNAVAILABLE');
  } finally { await client.end().catch(() => {}); }
}
export function applyRuntimeSnapshot(rows, master, environment = process.env) {
  const values = new Map();
  for (const row of rows) {
    if (row.key === null) continue;
    if (!runtimeKeys.includes(row.key)) throw Error('RUNTIME_CONFIGURATION_UNKNOWN_KEY');
    values.set(row.key, decryptValue(row.key, row.encrypted_value, master));
  }
  // Preserve existing synchronous consumers, but never let inherited business variables override PostgreSQL.
  for (const key of runtimeKeys) {
    delete environment[key];
    if (values.has(key)) environment[key] = values.get(key);
  }
  return values.size;
}
export async function loadRuntimeConfig(root, environment = process.env) {
  const bootstrap = await loadBootstrap(root, environment);
  const rows = await withConfigClient(bootstrap, async client => {
    const result = await client.query(
      'SELECT c.key, c.encrypted_value FROM commerce.runtime_configuration_state s LEFT JOIN commerce.runtime_configuration c ON true WHERE s.id=true');
    if (!result.rowCount) throw Error('RUNTIME_CONFIGURATION_NOT_INITIALIZED');
    return result.rows;
  });
  return applyRuntimeSnapshot(rows, bootstrap.configEncryptionKey, environment);
}
export async function saveRuntimeConfig(bootstrap, entries, { overwrite = true } = {}) {
  for (const [key, value] of Object.entries(entries)) {
    if (!runtimeKeys.includes(key) || typeof value !== 'string') throw Error('RUNTIME_CONFIGURATION_INVALID_ENTRY');
  }
  return withConfigClient(bootstrap, async client => {
    await client.query('BEGIN');
    try {
      for (const [key, value] of Object.entries(entries)) {
        const conflict = overwrite
          ? 'DO UPDATE SET encrypted_value=EXCLUDED.encrypted_value, revision=runtime_configuration.revision+1, updated_at=now()'
          : 'DO NOTHING';
        await client.query('INSERT INTO commerce.runtime_configuration(key, encrypted_value) VALUES($1,$2) ON CONFLICT(key) ' + conflict,
          [key, encryptValue(key, value, bootstrap.configEncryptionKey)]);
      }
      await client.query('INSERT INTO commerce.runtime_configuration_state(id) VALUES(true) ON CONFLICT DO NOTHING');
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
  });
}
