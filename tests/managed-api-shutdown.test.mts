import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { OwnedProcesses } from '../scripts/public-test-site.mjs';

test('managed API exposes its release and exits through the graceful IPC channel', { timeout: 30000 }, async () => {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address(); assert.ok(address && typeof address !== 'string');
  const port = address.port; await new Promise<void>(resolve => probe.close(() => resolve()));
  const owned = new OwnedProcesses();
  const child = owned.spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../apps/server/src/index.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, DATABASE_URL: '', REDIS_URL: '', ENABLE_WORKERS: 'true', ENABLE_VIDEO_DOWNLOADS: 'false',
      LOCAL_STORAGE_AUTO_START: 'false', HOST: '127.0.0.1', PORT: String(port), PUBLIC_TEST_RELEASE: 'shutdown-fixture' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/api/health');
        if (response.ok) {
          const body = await response.json();
          assert.equal(body.data.release, 'shutdown-fixture'); assert.equal(body.data.capabilities.productImageUpload, true);
          ready = true; break;
        }
      } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.equal(ready, true, 'Isolated API did not become healthy');
  } finally { await owned.stop(child, { timeoutMs: 10000 }); }
  assert.equal(child.exitCode, 0); assert.equal(child.killed, false);
});
