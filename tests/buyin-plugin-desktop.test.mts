import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import Fastify from 'fastify';
import WebSocket from 'ws';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { acquireDedicatedBrowser } from '../apps/server/src/modules/buyin-plugin-browser.ts';
import { registerBuyinPluginDesktop } from '../apps/server/src/modules/buyin-plugin-desktop.ts';

const path = '/api/v1/buyin-plugin-desktop';
const origin = 'https://admin.example.test';
const headers = { origin, cookie: 'ld_session=original' };

test('desktop tunnel enforces ownership, forwards binary data, and releases the browser', { timeout: 15_000 }, async () => {
  const vnc = createServer(socket => socket.on('data', data => socket.write(data)));
  vnc.listen(0, '127.0.0.1');
  await once(vnc, 'listening');
  const address = vnc.address();
  assert(address && typeof address !== 'string');
  const settings = {
    BUYIN_COLLECTOR_ENABLED: 'true', BUYIN_COLLECTOR_PLUGIN_DOWNLOADS: 'true', BUYIN_COLLECTOR_HEADLESS: 'false',
    BUYIN_COLLECTOR_CDP_URL: 'http://127.0.0.1:9222', BUYIN_PLUGIN_DESKTOP_VNC_PORT: String(address.port),
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const app = Fastify();
  let revoked = false;
  let bound = true;
  const checkBinding = async (workspace: string, actor: string, endpoint: string, expected?: string) => {
    assert.equal(endpoint, settings.BUYIN_COLLECTOR_CDP_URL);
    if (!bound || workspace !== 'workspace' || actor !== 'admin' || (expected && expected !== 'binding')) throw new HttpError(409, 'WRONG_BINDING');
    return 'binding';
  };
  await app.register(async desktop => {
    await registerBuyinPluginDesktop(desktop, {
      originAllowed: value => value === origin,
      authorize: async request => {
        const cookie = request.headers.cookie;
        if (!cookie || revoked) throw new HttpError(401, 'UNAUTHENTICATED');
        if (cookie.endsWith('member')) throw new HttpError(403, 'PLATFORM_ADMIN_REQUIRED');
        return { actorId: 'admin', workspaceId: cookie.endsWith('foreign') ? 'foreign' : 'workspace', sessionDigest: cookie };
      },
      bindings: { prepareDesktop: checkBinding, checkDesktopBinding: checkBinding }, lifetimeMs: 2200, attachMs: 600, recheckMs: 120,
    });
  });
  const api = await app.listen({ host: '127.0.0.1', port: 0 });
  const start = (overrides = headers) => app.inject({ method: 'POST', url: path, headers: overrides, payload: {} });
  async function newLease() {
    const response = await start();
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers['cache-control'], 'private, no-store');
    return response.json().data.id as string;
  }
  const connect = (id: string, options = headers) => {
    const client = new WebSocket(api.replace(/^http/, 'ws') + `${path}/${id}/socket`, { headers: options });
    client.on('error', () => {});
    return client;
  };
  async function rejectsUpgrade(id: string, code: number, options: typeof headers) {
    const client = connect(id, options);
    await assert.rejects(once(client, 'open'), new RegExp(`Unexpected server response: ${code}`));
  }
  const assertReleased = async () => {
    for (let i = 0; i < 50; i++) {
      const release = acquireDedicatedBrowser('collector');
      if (release) { release(); return; }
      await delay(10);
    }
    assert.fail('desktop must release its browser lease');
  };

  try {
    assert.equal((await start({ ...headers, cookie: '' })).statusCode, 401);
    assert.equal((await start({ ...headers, cookie: 'ld_session=member' })).statusCode, 403);
    assert.equal((await start({ ...headers, cookie: 'ld_session=foreign' })).statusCode, 409);
    assert.equal((await start({ ...headers, origin: 'https://foreign.example.test' })).statusCode, 403);
    assert.equal((await start({ ...headers, origin: '' })).statusCode, 403);
    assert.equal((await start({ ...headers, 'sec-fetch-site': 'same-site' } as typeof headers)).statusCode, 403);
    delete process.env.BUYIN_PLUGIN_DESKTOP_VNC_PORT;
    assert.equal((await start()).statusCode, 503);
    process.env.BUYIN_PLUGIN_DESKTOP_VNC_PORT = settings.BUYIN_PLUGIN_DESKTOP_VNC_PORT;
    const release = acquireDedicatedBrowser('collector');
    assert(release);
    try { assert.equal((await start()).statusCode, 409); } finally { release(); }

    const id = await newLease();
    assert.equal(acquireDedicatedBrowser('collector'), undefined);
    await rejectsUpgrade(id, 403, { ...headers, origin: 'https://foreign.example.test' });
    await rejectsUpgrade(id, 409, { ...headers, cookie: 'ld_session=another' });
    const client = connect(id);
    await once(client, 'open');
    await rejectsUpgrade(id, 409, headers);
    const echoed = once(client, 'message');
    const bytes = Buffer.from([0, 127, 128, 255]);
    client.send(bytes);
    assert.deepEqual(await echoed, [bytes, true]);
    const closed = once(client, 'close');
    const response = await app.inject({ method: 'POST', url: `${path}/${id}/close`, headers, payload: {} });
    assert.equal(response.statusCode, 200, response.body);
    await closed;
    await assertReleased();

    const disconnected = connect(await newLease());
    await once(disconnected, 'open');
    const disconnectedClosed = once(disconnected, 'close');
    disconnected.close();
    await disconnectedClosed;
    await assertReleased();

    const invalidated = connect(await newLease());
    await once(invalidated, 'open');
    bound = false;
    await once(invalidated, 'close');
    await assertReleased();
    bound = true;

    const unauthorized = connect(await newLease());
    await once(unauthorized, 'open');
    revoked = true;
    await once(unauthorized, 'close');
    await assertReleased();
    revoked = false;

    await newLease();
    await delay(700);
    await assertReleased();
    const expiring = connect(await newLease());
    await once(expiring, 'open');
    await once(expiring, 'close');
    await assertReleased();

    const closing = connect(await newLease());
    await once(closing, 'open');
    const closingSocket = once(closing, 'close');
    await app.close();
    await closingSocket;
    await assertReleased();
  } finally {
    await app.close();
    await new Promise<void>(resolve => vnc.close(() => resolve()));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
