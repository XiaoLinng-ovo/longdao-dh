import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startVideoDownloadWorker } from '../apps/server/src/workers/video-downloads.js';

test('download worker shutdown waits for in-flight ingestion instead of interrupting it', async () => {
  let resolveWork!: (value: boolean) => void, calls = 0, stopped = false;
  const pending = new Promise<boolean>(resolve => { resolveWork = resolve; });
  const stop = startVideoDownloadWorker(error => { throw error; }, async () => { calls++; return pending; });
  const closing = stop().then(() => { stopped = true; });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(stopped, false); assert.equal(calls, 1);
  resolveWork(true); await closing;
  assert.equal(stopped, true); assert.equal(calls, 1);
});

test('download errors are reported before graceful shutdown completes', async () => {
  const failure = new Error('fixture download error'), errors: unknown[] = [];
  const stop = startVideoDownloadWorker(error => errors.push(error), async () => { throw failure; });
  await stop(); assert.deepEqual(errors, [failure]);
});
