import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { preflightOriginalStorage } from '../apps/server/src/modules/original-storage-preflight.ts';

test('generation storage probe is bounded, scoped and never changes existing assets', async t => {
  const storage = getObjectStorage();
  const input = { workspaceId: 'workspace-fixture', taskId: 'task-fixture' };
  const objects = new Map<string, Buffer>([['existing/video.mp4', Buffer.from('keep')]]);
  const calls: { operation: string; bucket: string; key: string }[] = [];
  let putFailure: unknown, readFailure: unknown, badRead = false, deleteFails = false, deleteThrows = false;
  t.mock.method(storage, 'putObject', async (request: Parameters<typeof storage.putObject>[0]) => {
    calls.push({ operation: 'put', bucket: request.bucket!, key: request.objectKey });
    const body = Buffer.from(request.body);
    assert.ok(body.length < 128);
    assert.equal(request.cacheControl, 'no-store');
    objects.set(request.objectKey, body);
    if (putFailure) throw putFailure; // Simulate a committed write with an uncertain response too.
    return { bucket: request.bucket!, objectKey: request.objectKey, byteSize: body.length };
  });
  t.mock.method(storage, 'readObject', async (bucket: string, key: string, maxBytes: number) => {
    calls.push({ operation: 'read', bucket, key });
    assert.equal(maxBytes, objects.get(key)!.length);
    if (readFailure) throw readFailure;
    return badRead ? Buffer.from('wrong') : objects.get(key)!;
  });
  t.mock.method(storage, 'deleteObject', async (bucket: string, key: string) => {
    calls.push({ operation: 'delete', bucket, key });
    if (deleteThrows) throw new Error('private cleanup path');
    if (deleteFails) return false;
    objects.delete(key); return true;
  });
  const reject = async (code: string) => {
    await assert.rejects(() => preflightOriginalStorage(input), (error: any) => {
      assert.equal(error.code, code);
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /尚未开始新的配音或视频生成/);
      assert.doesNotMatch(error.message, /private|credential|secret|existing\/video/);
      return true;
    });
  };
  await t.test('successful write, exact bounded readback and cleanup', async () => {
    await preflightOriginalStorage(input);
    assert.deepEqual(calls.map(c => c.operation), ['put', 'read', 'delete']);
    assert.equal(new Set(calls.map(c => c.key)).size, 1);
    assert.ok(calls.every(c => c.bucket === storage.defaultBucket));
    assert.match(calls[0].key, /^workspace-fixture\/generation-preflight\/task-fixture\/[a-f0-9-]{36}\.txt$/);
    assert.deepEqual([...objects.keys()], ['existing/video.mp4']);
  });
  await t.test('concurrent checks use independent objects', async () => {
    calls.length = 0;
    await Promise.all([preflightOriginalStorage(input), preflightOriginalStorage(input)]);
    assert.equal(new Set(calls.filter(c => c.operation === 'put').map(c => c.key)).size, 2);
    assert.deepEqual([...objects.keys()], ['existing/video.mp4']);
  });
  await t.test('capacity error is preserved and uncertain uploaded object is cleaned', async () => {
    calls.length = 0;
    putFailure = { code: 'XMinioStorageFull', message: 'private disk path' };
    await reject('STORAGE_CAPACITY_EXCEEDED');
    assert.deepEqual(calls.map(c => c.operation), ['put', 'delete']);
    assert.deepEqual([...objects.keys()], ['existing/video.mp4']);
    putFailure = undefined;
  });
  await t.test('write permission error is sanitized', async () => {
    putFailure = { name: 'AccessDenied', message: 'secret credential' };
    await reject('STORAGE_ACCESS_DENIED');
    putFailure = undefined;
  });
  await t.test('read permission error is sanitized and object removed', async () => {
    readFailure = { $metadata: { httpStatusCode: 403 }, message: 'private' };
    await reject('STORAGE_ACCESS_DENIED');
    assert.deepEqual([...objects.keys()], ['existing/video.mp4']);
    readFailure = undefined;
  });
  await t.test('missing readback or mismatched bytes fail closed', async () => {
    readFailure = new Error('private missing object');
    await reject('STORAGE_UNAVAILABLE');
    readFailure = undefined; badRead = true;
    await reject('STORAGE_UNAVAILABLE');
    badRead = false;
    assert.deepEqual([...objects.keys()], ['existing/video.mp4']);
  });
  await t.test('cleanup false or exception blocks new generation', async () => {
    deleteFails = true;
    await reject('STORAGE_PREFLIGHT_CLEANUP_FAILED');
    deleteFails = false; deleteThrows = true;
    await reject('STORAGE_PREFLIGHT_CLEANUP_FAILED');
    deleteThrows = false;
  });
  await t.test('cleanup failure does not mask original capacity failure', async () => {
    deleteFails = true; putFailure = { code: 'ENOSPC', message: 'private' };
    await reject('STORAGE_CAPACITY_EXCEEDED');
    deleteFails = false; putFailure = undefined;
  });
  assert.equal(objects.get('existing/video.mp4')!.toString(), 'keep');
});
