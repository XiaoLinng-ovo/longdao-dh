import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { createGracefulShutdown } from '../apps/server/src/infrastructure/graceful-shutdown.js';

test('HTTP remains available until active work drains, then closes exactly once', async () => {
  const server = createServer((_req, res) => res.end('healthy'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  let release!: () => void;
  const work = new Promise<void>(resolve => { release = resolve; });
  let drainCalls = 0, closeCalls = 0;
  const shutdown = createGracefulShutdown(async () => { drainCalls++; await work; }, async () => {
    closeCalls++;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const pending = shutdown();
  try {
    assert.equal(shutdown(), pending);
    const response = await fetch(`http://127.0.0.1:${address.port}`, { signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'healthy');
    assert.equal(closeCalls, 0);
  } finally { release(); await pending; }
  assert.equal(drainCalls, 1);
  assert.equal(closeCalls, 1);
  assert.equal(server.listening, false);
});

test('failed drain does not close HTTP or start duplicate shutdowns', async () => {
  const failure = new Error('drain failed');
  let closes = 0;
  const shutdown = createGracefulShutdown(async () => { throw failure; }, async () => { closes++; });
  const pending = shutdown();
  await assert.rejects(pending, error => error === failure);
  assert.equal(shutdown(), pending);
  assert.equal(closes, 0);
});
