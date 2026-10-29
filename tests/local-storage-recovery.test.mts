import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withLocalStorageRecovery } from '../apps/server/src/infrastructure/local-storage.ts';
import { isManagedMinioProcess } from '../scripts/local-minio-process.mjs';

test('recovers rejected credentials once and retries the original read', async () => {
  let calls = 0, recoveries = 0;
  const result = await withLocalStorageRecovery(async () => {
    if (++calls === 1) throw { $metadata: { httpStatusCode: 403 } };
    return 'existing-file';
  }, async () => { recoveries++; return true; });
  assert.equal(result, 'existing-file');
  assert.equal(calls, 2);
  assert.equal(recoveries, 1);
});

test('recovers a stopped service but never retries missing objects', async () => {
  let calls = 0;
  assert.equal(await withLocalStorageRecovery(async () => {
    if (++calls === 1) throw { code: 'ECONNREFUSED' };
    return true;
  }, async () => true), true);
  let recoveries = 0;
  const missing = { $metadata: { httpStatusCode: 404 } };
  await assert.rejects(withLocalStorageRecovery(async () => { throw missing; }, async () => { recoveries++; return true; }), error => error === missing);
  assert.equal(recoveries, 0);
});

test('preserves failures when recovery is disabled or the retry fails', async () => {
  const denied = { $metadata: { httpStatusCode: 403 } };
  await assert.rejects(withLocalStorageRecovery(async () => { throw denied; }, async () => false), error => error === denied);
  let calls = 0;
  await assert.rejects(withLocalStorageRecovery(async () => { calls++; throw denied; }, async () => true), error => error === denied);
  assert.equal(calls, 2);
});

test('repairs only the exact repository binary, data directory and loopback port', () => {
  const binary = 'D:/work/platform/.local/minio/minio.exe';
  const data = 'D:/work/platform/.local/minio/data';
  const process = { ProcessId: 1234, ExecutablePath: binary,
    CommandLine: '"' + binary + '" server "' + data + '" --address 127.0.0.1:9000' };
  assert.equal(isManagedMinioProcess(process, binary, data), true);
  assert.equal(isManagedMinioProcess({ ...process, ExecutablePath: 'C:/other/minio.exe' }, binary, data), false);
  assert.equal(isManagedMinioProcess({ ...process, CommandLine: process.CommandLine.replace(data, data + '-empty') }, binary, data), false);
  assert.equal(isManagedMinioProcess({ ...process, CommandLine: process.CommandLine.replace('127.0.0.1:9000', '0.0.0.0:9000') }, binary, data), false);
  assert.equal(isManagedMinioProcess({ ...process, ProcessId: 0 }, binary, data), false);
});
