import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { encryptValue, decryptValue, applyRuntimeSnapshot, readBootstrap, loadRuntimeConfig, saveRuntimeConfig, runtimeKeys } from '@longdao/runtime-config';

const master = randomBytes(32).toString('hex');
test('configuration uses authenticated encryption bound to the exact configuration key', () => {
  const encrypted = encryptValue('SMTP_PASS', 'private-fixture', master);
  assert.doesNotMatch(JSON.stringify(encrypted), /private-fixture/);
  assert.equal(decryptValue('SMTP_PASS', encrypted, master), 'private-fixture');
  assert.throws(() => decryptValue('REDIS_URL', encrypted, master), /DECRYPTION_FAILED/);
  assert.throws(() => decryptValue('SMTP_PASS', encrypted, randomBytes(32).toString('hex')), /DECRYPTION_FAILED/);
  assert.notEqual(encryptValue('SMTP_PASS', 'private-fixture', master).iv, encrypted.iv);
});
test('database snapshot replaces inherited settings, removes missing keys and preserves OS/process identity', () => {
  const env = { SMTP_PASS: 'old-private-fixture', BUYIN_COLLECTOR_PLUGIN_DOWNLOADS: 'false', ENABLE_WORKERS: 'true', PATH: 'operating-system', PORT: '4999', NODE_ENV: 'production' };
  const count = applyRuntimeSnapshot([
    { key: 'SMTP_PASS', encrypted_value: encryptValue('SMTP_PASS', 'database-value', master) },
    { key: 'BUYIN_COLLECTOR_PLUGIN_DOWNLOADS', encrypted_value: encryptValue('BUYIN_COLLECTOR_PLUGIN_DOWNLOADS', 'true', master) },
    { key: 'BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID', encrypted_value: encryptValue('BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID', 'a'.repeat(32), master) },
  ], master, env);
  assert.equal(count, 3); assert.equal(env.SMTP_PASS, 'database-value');
  assert.equal(env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS, 'true'); assert.equal(env.ENABLE_WORKERS, undefined);
  assert.equal(env.BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID, 'a'.repeat(32));
  assert.equal(env.PATH, 'operating-system'); assert.equal(env.PORT, '4999'); assert.equal(env.NODE_ENV, 'production');
});
test('invalid snapshot is rejected without partially applying business settings', () => {
  const env = { SMTP_PASS: 'untouched' };
  assert.throws(() => applyRuntimeSnapshot([{ key: 'SMTP_PASS', encrypted_value: encryptValue('SMTP_PASS', 'new', master) },
    { key: 'NODE_OPTIONS', encrypted_value: encryptValue('NODE_OPTIONS', '--require=malicious', master) }], master, env), /UNKNOWN_KEY/);
  assert.equal(env.SMTP_PASS, 'untouched');
});
test('root encryption keys and process executable settings cannot be saved as runtime configuration', async () => {
  for (const key of ['SETTINGS_ENCRYPTION_KEY', 'ACCOUNT_CLOSURE_LEDGER_SECRET', 'ALIPAY_ENCRYPTION_KEY', 'NODE_OPTIONS', 'PATH', 'DATABASE_URL']) {
    assert.equal(runtimeKeys.includes(key), false);
    await assert.rejects(saveRuntimeConfig({}, { [key]: 'forbidden' }), /INVALID_ENTRY/);
  }
});
test('legacy .env and DATABASE_URL never substitute for a missing bootstrap file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-config-'));
  try {
    await writeFile(join(root, '.env'), 'DATABASE_URL=postgresql://legacy-secret@invalid/test');
    await assert.rejects(loadRuntimeConfig(root, { DATABASE_URL: 'postgresql://env-secret@invalid/test' }), /BOOTSTRAP_UNAVAILABLE/);
    await mkdir(join(root, '.local/bootstrap'), { recursive: true });
    await writeFile(join(root, '.local/bootstrap/connection.json'), JSON.stringify({version: 1,
      configEncryptionKey: master, values: {DATABASE_URL: 'postgresql://fixture@localhost/test', SETTINGS_ENCRYPTION_KEY:'fixture-root', NODE_OPTIONS:'bad'}}), {mode:0o600});
    await assert.rejects(readBootstrap(root, {}), /BOOTSTRAP_UNAVAILABLE/);
  } finally { await rm(root, {recursive:true,force:true}); }
});
