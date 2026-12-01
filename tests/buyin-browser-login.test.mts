import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuyinBrowserLogins } from '../apps/server/src/modules/buyin-browser-login.ts';

test('web login isolates browsers, never exposes CDP, leases collector sessions and cleans up', async () => {
  const previous = process.env.BUYIN_COLLECTOR_ENABLED;
  process.env.BUYIN_COLLECTOR_ENABLED = 'true';
  let now = 1000;
  const drivers: Array<{ emit: (message: any) => void; exit: () => void; commands: unknown[]; closed: boolean }> = [];
  const manager = new BuyinBrowserLogins(async (emit, exit) => {
    const driver = { emit, exit, commands: [] as unknown[], closed: false };
    drivers.push(driver);
    emit({ type: 'endpoint', endpoint: 'http://127.0.0.1:45678' });
    return { send: command => { driver.commands.push(command); }, close: async () => { driver.closed = true; exit(); } };
  }, () => now);
  try {
    const first = await manager.start('workspace-a', 'admin-a');
    assert.equal(first.status, 'starting');
    assert.deepEqual(await manager.get('workspace-b', 'admin-a'), { id: '', status: 'disconnected', busy: false });
    assert.equal((await manager.get('workspace-a', 'admin-b')).status, 'disconnected');
    drivers[0].emit({ type: 'state', status: 'waiting', image: 'aGVsbG8=' });
    const waiting = await manager.get('workspace-a', 'admin-a');
    assert.equal(waiting.image, 'data:image/jpeg;base64,aGVsbG8=');
    assert.ok(!JSON.stringify(waiting).includes('45678'));
    assert.equal((await manager.start('workspace-a', 'admin-a')).id, first.id);
    assert.equal(drivers.length, 1);
    await assert.rejects(manager.command('workspace-a', 'admin-b', first.id, { type: 'refresh' }), /登录会话已变化/);
    await manager.command('workspace-a', 'admin-a', first.id, { type: 'click', x: 200, y: 300 });
    assert.deepEqual(drivers[0].commands, [{ type: 'click', x: 200, y: 300 }]);
    await assert.rejects(manager.command('workspace-a', 'admin-a', first.id, { type: 'refresh' }), /操作过快/);
    assert.throws(() => manager.acquire('workspace-a', 'admin-a'), /BUYIN_BROWSER_LOGIN_REQUIRED/);
    drivers[0].emit({ type: 'state', status: 'ready' });
    assert.equal((await manager.get('workspace-a', 'admin-a')).image, undefined);
    const lease = manager.acquire('workspace-a', 'admin-a');
    assert.equal(lease.endpoint, 'http://127.0.0.1:45678');
    assert.throws(() => manager.acquire('workspace-a', 'admin-a'), /其他采集任务/);
    await assert.rejects(manager.cancel('workspace-a', 'admin-a', first.id), /先暂停或结束/);
    now += 2 * 60 * 60_000;
    await manager.sweep();
    assert.equal(drivers[0].closed, false, 'active collection must retain the browser');
    lease.release();
    now += 61 * 60_000;
    assert.equal((await manager.get('workspace-a', 'admin-a')).status, 'disconnected');
    assert.equal(drivers[0].closed, true);
    const next = await manager.start('workspace-a', 'admin-a');
    assert.notEqual(next.id, first.id);
    await assert.rejects(manager.cancel('workspace-a', 'admin-a', first.id), /登录会话已变化/);
    await manager.cancel('workspace-a', 'admin-a', next.id);
    assert.equal(drivers[1].closed, true);
  } finally {
    await manager.close();
    if (previous === undefined) delete process.env.BUYIN_COLLECTOR_ENABLED; else process.env.BUYIN_COLLECTOR_ENABLED = previous;
  }
});

test('cancellation while Chrome is starting closes the late-created browser', async () => {
  const previous = process.env.BUYIN_COLLECTOR_ENABLED;
  process.env.BUYIN_COLLECTOR_ENABLED = 'true';
  let finish!: () => void;
  let closed = false;
  const manager = new BuyinBrowserLogins(() => new Promise(resolve => {
    finish = () => resolve({ send() {}, async close() { closed = true; } });
  }));
  try {
    const session = await manager.start('workspace', 'admin');
    const cancel = manager.cancel('workspace', 'admin', session.id);
    finish();
    await cancel;
    assert.equal(closed, true);
    assert.equal((await manager.get('workspace', 'admin')).status, 'disconnected');
  } finally {
    await manager.close();
    if (previous === undefined) delete process.env.BUYIN_COLLECTOR_ENABLED; else process.env.BUYIN_COLLECTOR_ENABLED = previous;
  }
});

test('expired and failed sessions cannot be leased or resurrected by late driver messages', async () => {
  const previous = process.env.BUYIN_COLLECTOR_ENABLED;
  process.env.BUYIN_COLLECTOR_ENABLED = ' true ';
  let now = 1000;
  let emit!: (message: any) => void;
  let closed = 0;
  const manager = new BuyinBrowserLogins(async onMessage => {
    emit = onMessage;
    return { send() {}, async close() { closed++; } };
  }, () => now);
  try {
    await manager.start('workspace', 'admin');
    emit({ type: 'endpoint', endpoint: 'https://public.invalid:9222' });
    emit({ type: 'state', status: 'ready' });
    assert.throws(() => manager.acquire('workspace', 'admin'), /LOGIN_REQUIRED/);
    emit({ type: 'endpoint', endpoint: 'http://127.0.0.1:45678' });
    emit({ type: 'state', status: 'ready' });
    emit({ type: 'error' });
    emit({ type: 'state', status: 'ready' });
    assert.equal((await manager.get('workspace', 'admin')).status, 'failed');
    assert.throws(() => manager.acquire('workspace', 'admin'), /LOGIN_REQUIRED/);
    now += 6000;
    await manager.start('workspace', 'admin');
    emit({ type: 'state', status: 'waiting', image: 'aGVsbG8=' });
    now += 11 * 60_000;
    assert.equal((await manager.get('workspace', 'admin')).status, 'disconnected');
    assert.equal(closed, 2);
    await manager.start('workspace', 'admin');
    emit({ type: 'endpoint', endpoint: 'http://127.0.0.1:45678' });
    emit({ type: 'state', status: 'ready' });
    now += 61 * 60_000;
    assert.throws(() => manager.acquire('workspace', 'admin'), /LOGIN_REQUIRED/);
    await manager.sweep();
    assert.equal(closed, 3);
  } finally {
    await manager.close();
    if (previous === undefined) delete process.env.BUYIN_COLLECTOR_ENABLED; else process.env.BUYIN_COLLECTOR_ENABLED = previous;
  }
});

test('login capacity is bounded and released after cancellation', async () => {
  const previous = process.env.BUYIN_COLLECTOR_ENABLED;
  process.env.BUYIN_COLLECTOR_ENABLED = 'true';
  const manager = new BuyinBrowserLogins(async () => ({ send() {}, async close() {} }));
  try {
    const sessions = [];
    for (let n = 0; n < 5; n++) sessions.push(await manager.start('workspace', 'admin-' + n));
    await assert.rejects(manager.start('workspace', 'admin-5'), /登录会话较多/);
    await manager.cancel('workspace', 'admin-0', sessions[0].id);
    assert.equal((await manager.start('workspace', 'admin-5')).status, 'starting');
  } finally {
    await manager.close();
    if (previous === undefined) delete process.env.BUYIN_COLLECTOR_ENABLED; else process.env.BUYIN_COLLECTOR_ENABLED = previous;
  }
});
