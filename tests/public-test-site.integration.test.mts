import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { supervise } from '../scripts/public-test-site.mjs';
import { billingTestDatabase } from './billing-test-database.mts';

async function freePort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>(resolve => server.close(() => resolve())); return address.port;
}

test('managed startup, release update, domain rotation and graceful stop use only isolated owned services', {
  skip: !process.env.DATABASE_URL, timeout: 90000,
}, async () => {
  const dispose = await billingTestDatabase();
  const directory = await mkdtemp(join(tmpdir(), 'public-test-lifecycle-'));
  const dist = join(directory, 'build-fixture'); await mkdir(dist);
  await writeFile(join(dist, 'index.html'), '<!doctype html><html><body>Isolated managed test site</body></html>');
  const ports = new Set<number>(); while (ports.size < 3) ports.add(await freePort());
  const [apiPort, webPort, controlPort] = [...ports];
  const originalFetch = globalThis.fetch;
  const originalEnv = { workers: process.env.ENABLE_WORKERS, downloads: process.env.ENABLE_VIDEO_DOWNLOADS, redis: process.env.REDIS_URL };
  process.env.ENABLE_WORKERS = 'false'; process.env.ENABLE_VIDEO_DOWNLOADS = 'false'; process.env.REDIS_URL = '';
  let token = '', started = false, failBuild = false;
  // Keep the entire test offline: map only the fixture's assigned public origins to its local gateway.
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (/^fixture-\d+-\d+\.trycloudflare\.com$/.test(url.hostname)) return originalFetch('http://127.0.0.1:' + webPort + url.pathname + url.search, init);
    return originalFetch(input, init);
  };
  const control = async (action: string, auth = token) => {
    const response = await originalFetch('http://127.0.0.1:' + controlPort + '/' + action, {
      method: action === 'status' ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + auth },
    });
    return { response, body: await response.json() };
  };
  try {
    const first = await supervise({ apiPort, webPort, controlPort, runtimeDirectory: directory, buildDirectory: dist, build: async () => { if (failBuild) throw new Error('fixture build failed'); }, enableWorkers: false, enableVideoDownloads: false,
      tunnelExecutable: process.execPath, tunnelArguments: [fileURLToPath(new URL('./fixtures/public-test-tunnel.mjs', import.meta.url))] });
    started = true;
    token = JSON.parse(await readFile(join(directory, 'public-test-site.json'), 'utf8')).token;
    assert.equal(first.phase, 'ready'); assert.ok(first.origin); assert.ok(first.release);
    assert.equal((await control('status', 'wrong-token')).response.status, 403);
    const status = (await control('status')).body;
    assert.equal(status.token, undefined); assert.equal(status.phase, 'ready');

    failBuild = true;
    const failed = await control('update'); assert.equal(failed.response.status, 500);
    assert.match(failed.body.error, /fixture build failed/);
    assert.equal((await (await originalFetch('http://127.0.0.1:' + webPort + '/api/health')).json()).data.release, first.release);
    failBuild = false;

    const updated = await control('update'); assert.equal(updated.response.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.phase, 'ready'); assert.equal(updated.body.origin, first.origin);
    assert.notEqual(updated.body.release, first.release);
    assert.notEqual(updated.body.apiPid, first.apiPid);
    const beforeRotation = (await control('status')).body;
    const rotated = await control('reconnect'); assert.equal(rotated.response.status, 200, JSON.stringify(rotated.body));
    assert.notEqual(rotated.body.origin, first.origin); assert.equal(rotated.body.release, updated.body.release);
    const afterRotation = (await control('status')).body;
    assert.equal(afterRotation.release, beforeRotation.release);
    assert.equal(afterRotation.apiPid, beforeRotation.apiPid);
    for (const [origin, allowed] of [[first.origin, false], [rotated.body.origin, true]] as const) {
      const preflight = await originalFetch('http://127.0.0.1:' + webPort + '/api/v1/assets/images', { method: 'OPTIONS', headers: { origin } });
      assert.equal(preflight.headers.get('access-control-allow-origin') === origin, allowed);
    }
    const stopped = await control('stop'); assert.equal(stopped.response.status, 200); assert.equal(stopped.body.phase, 'stopped');
    started = false;
    await assert.rejects(readFile(join(directory, 'public-web-origin.json')), /ENOENT/);
    console.log(JSON.stringify({ updatedWithoutChangingUrl: true, rotatedWithoutApiRestart: true, unregisteredOldOrigin: true, gracefulStop: true }));
  } finally {
    if (started && token) await control('stop');
    globalThis.fetch = originalFetch;
    for (const [key, value] of [['ENABLE_WORKERS', originalEnv.workers], ['ENABLE_VIDEO_DOWNLOADS', originalEnv.downloads], ['REDIS_URL', originalEnv.redis]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
    await dispose(); await rm(directory, { recursive: true, force: true });
  }
});
