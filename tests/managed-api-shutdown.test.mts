import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { OwnedProcesses } from '../scripts/public-test-site.mjs';
import { billingTestDatabase } from './billing-test-database.mts';
import { runtimeConfigFixture } from './runtime-config-fixture.mts';

test('managed API exposes its release and exits through the graceful IPC channel', { timeout: 60000, skip: !process.env.DATABASE_URL }, async () => {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address(); assert.ok(address && typeof address !== 'string');
  const port = address.port; await new Promise<void>(resolve => probe.close(() => resolve()));
  const dispose = await billingTestDatabase();
  const fixture = await runtimeConfigFixture(process.env.DATABASE_URL!);
  const owned = new OwnedProcesses();
  const child = owned.spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../apps/server/src/index.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, APP_BOOTSTRAP_FILE: fixture.file, DATABASE_URL: 'postgresql://invalid/poisoned', REDIS_URL: '', ENABLE_WORKERS: 'true', ENABLE_VIDEO_DOWNLOADS: 'false',
      LOCAL_STORAGE_AUTO_START: 'false', RUNTIME_HOST: '127.0.0.1', RUNTIME_PORT: String(port), PUBLIC_TEST_RELEASE: 'shutdown-fixture' },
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
  } finally {
    try { await owned.stop(child, { timeoutMs: 10000 }); }
    finally { await fixture.dispose(); await dispose(); }
  }
  assert.equal(child.exitCode, 0); assert.equal(child.killed, false);
});
