import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import { resolve } from 'node:path';
import { BuyinBrowserLogins, startDriver } from '../apps/server/src/modules/buyin-browser-login.ts';
import type { BuyinBrowserBinding, BuyinBrowserBindingStore } from '../apps/server/src/modules/buyin-browser-binding.ts';

function setTestEnv(t: TestContext, settings: Record<string, string>) {
  const previous = Object.keys(settings).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

beforeEach(t => setTestEnv(t, { BUYIN_COLLECTOR_ENABLED: 'true', BUYIN_COLLECTOR_PLUGIN_DOWNLOADS: 'false', BUYIN_COLLECTOR_CDP_URL: 'http://localhost:9222' }));

function memoryBindings(): BuyinBrowserBindingStore {
  let binding: BuyinBrowserBinding | undefined;
  return {
    async get() { return binding; },
    async insert(value) { if (binding) return false; binding = value; return true; },
    async delete(value) { if (binding?.id !== value.id) return false; binding = undefined; return true; },
  };
}

test('shared plugin browser accepts loopback hostnames without exposing the address', async () => {
  process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'true';
  let emit!: (message: any) => void;
  const manager = new BuyinBrowserLogins(async onMessage => {
    emit = onMessage;
    return { send() {}, async close() {} };
  }, Date.now, 'buyin', memoryBindings());
  try {
    await manager.start('shared', 'tester');
    await new Promise(resolve => setImmediate(resolve));
    emit({ type: 'endpoint', endpoint: 'http://localhost:9222' });
    emit({ type: 'state', status: 'ready' });
    const view = await manager.get('shared', 'tester');
    assert.equal(view.status, 'ready');
    assert.equal('endpoint' in view, false);
    const lease = manager.acquire('shared', 'tester');
    assert.equal(lease.endpoint, 'http://localhost:9222');
    lease.release();
  } finally { await manager.close(); }
});

test('driver exit preserves the safe reason emitted before shutdown', async () => {
  let emit!: (message: any) => void;
  let exit!: () => void;
  const manager = new BuyinBrowserLogins(async (message, onExit) => {
    emit = message; exit = onExit;
    return { send() {}, async close() {} };
  }, Date.now, 'douyin');
  try {
    await manager.start('local', 'tester');
    await new Promise(resolve => setImmediate(resolve));
    emit({ type: 'error', code: 'BUYIN_LOGIN_HOST_UNSUPPORTED' });
    exit();
    const view = await manager.get('local', 'tester');
    assert.equal(view.status, 'failed');
    assert.match(view.error!, /尚未支持的地址/);
  } finally { await manager.close(); }
});

test('a persisted browser binding recovers after a throttled CDP reconnect', async () => {
  process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'true';
  let now = 1000;
  const drivers: { emit: (message: any) => void; exit: () => void }[] = [];
  const bindings = memoryBindings();
  const manager = new BuyinBrowserLogins(async (emit, exit) => {
    drivers.push({ emit, exit });
    return { send() {}, async close() {} };
  }, () => now, 'buyin', bindings);
  const ready = (index: number) => {
    drivers[index].emit({ type: 'endpoint', endpoint: 'http://localhost:9222' });
    drivers[index].emit({ type: 'state', status: 'ready' });
  };
  const cdpUnavailable = (index: number) => {
    drivers[index].emit({ type: 'error', code: 'BUYIN_LOGIN_CHROME_DISCONNECTED' });
    drivers[index].exit();
  };
  const get = () => manager.get('workspace', 'admin');
  try {
    await manager.start('workspace', 'admin');
    ready(0);
    assert.equal((await get()).status, 'ready');
    const bindingId = (await bindings.get())?.id;
    assert.ok(bindingId);
    drivers[0].exit();
    assert.equal((await get()).status, 'starting');

    cdpUnavailable(1);
    now += 29_999;
    assert.equal((await get()).status, 'failed');
    assert.equal(drivers.length, 2);
    now++;
    assert.equal((await manager.get('another-workspace', 'admin')).status, 'disconnected');
    assert.equal(drivers.length, 2);
    const [first, second] = await Promise.all([get(), get()]);
    assert.equal(first.status, 'starting');
    assert.equal(first.id, second.id);
    assert.equal(drivers.length, 3);

    cdpUnavailable(2);
    assert.equal((await get()).status, 'failed');
    now += 30_000;
    assert.equal((await get()).status, 'starting');
    ready(3);
    assert.equal((await get()).status, 'ready');
    assert.equal((await bindings.get())?.id, bindingId);
  } finally { await manager.close(); }
});

test('lost release is cancelled before a new press, and rejected execution is not accepted', async () => {
  let emit!: (message: any) => void;
  const phases: string[] = [];
  let fail = false;
  const manager = new BuyinBrowserLogins(async onMessage => {
    emit = onMessage;
    return { async send(command) {
      if (command.type !== 'pointer') return;
      phases.push(command.phase);
      if (fail) throw new Error('driver did not execute');
    }, async close() {} };
  }, Date.now, 'douyin');
  try {
    const session = await manager.start('local', 'tester');
    await new Promise(resolve => setImmediate(resolve));
    emit({ type: 'state', status: 'waiting', image: 'aGVsbG8=' });
    const down = () => manager.command('local', 'tester', session.id, { type: 'pointer', phase: 'down', x: 100, y: 100 });
    await down(); await down();
    assert.deepEqual(phases, ['down', 'cancel', 'down']);
    fail = true;
    await assert.rejects(down(), /driver did not execute/);
    assert.match((await manager.get('local', 'tester')).error!, /driver did not execute/);
    fail = false;
    await down();
    assert.equal(phases.at(-2), 'cancel', 'failed recovery attempted a release');
    assert.equal((await manager.get('local', 'tester')).error, undefined);
  } finally { await manager.close(); }
});

test('stdio input waits for acknowledgments and preserves the browser after input timeout', async () => {
  const driver = await startDriver(() => {}, () => {}, 'buyin', resolve('tests/fixtures/remote-input-protocol.py'));
  try {
    let complete = false;
    const press = Promise.resolve(driver.send({ type: 'pointer', phase: 'down', x: 100, y: 100 })).then(() => { complete = true; });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(complete, false, 'writing stdin is not browser execution');
    await press;
    await assert.rejects(Promise.resolve(driver.send({ type: 'pointer', phase: 'move', x: 200, y: 100 })), /未执行操作/);
    await assert.rejects(Promise.resolve(driver.send({ type: 'pointer', phase: 'up', x: 200, y: 100 })), /已取消本次操作/);
    await driver.send({ type: 'pointer', phase: 'down', x: 100, y: 100 });
  } finally { await driver.close(); }
});

test('live pointer moves retain ordering, release bypasses throttling and driver errors are visible', async () => {
  let now = 1000;
  let emit!: (message: any) => void;
  const commands: any[] = [];
  const manager = new BuyinBrowserLogins(async onMessage => {
    emit = onMessage;
    return { send(command) { commands.push(command); }, async close() {} };
  }, () => now, 'douyin');
  try {
    const session = await manager.start('workspace', 'admin');
    await new Promise(resolve => setImmediate(resolve));
    emit({ type: 'state', status: 'waiting', image: 'aGVsbG8=' });
    const command = (phase: 'down' | 'move' | 'up' | 'cancel') => manager.command('workspace', 'admin', session.id, { type: 'pointer', phase, x: 100, y: 100 });
    await command('down');
    await command('move');
    assert.deepEqual(await command('move'), { accepted: true });
    await command('up');
    assert.deepEqual(commands.map(c => c.phase), ['down', 'move', 'up']);
    await assert.rejects(command('move'), /拖动已结束/);
    now += 300;
    await command('down');
    emit({ type: 'interaction_error' });
    assert.match((await manager.get('workspace', 'admin')).error!, /远程操作执行失败/);
    emit({ type: 'interaction_ok' });
    assert.equal((await manager.get('workspace', 'admin')).error, undefined);
    now += 300;
    await command('down');
    emit({ type: 'endpoint', endpoint: 'http://127.0.0.1:12345' });
    emit({ type: 'state', status: 'ready' });
    await command('cancel');
    assert.equal(commands.at(-1).phase, 'cancel');
  } finally { await manager.close(); }
});

test('rapid re-grabs and movement bursts do not cancel input, while start floods remain bounded', async () => {
  let now = 1000;
  let emit!: (message: any) => void;
  const sent: any[] = [];
  const manager = new BuyinBrowserLogins(async onMessage => {
    emit = onMessage;
    return { send(command) { sent.push(command); }, async close() {} };
  }, () => now, 'douyin');
  try {
    const session = await manager.start('local', 'admin');
    await new Promise(resolve => setImmediate(resolve));
    emit({ type: 'state', status: 'waiting', image: 'aGVsbG8=' });
    const command = (phase: 'down' | 'move' | 'up', x = 100) => manager.command('local', 'admin', session.id, { type: 'pointer', phase, x, y: 100 });
    await manager.command('local', 'admin', session.id, { type: 'refresh' });
    await command('down'); await command('up');
    now += 50;
    await command('down');
    await command('move', 200);
    now += 5;
    await command('move', 250);
    now += 20;
    await command('move', 300);
    await command('up', 350);
    assert.deepEqual(sent.slice(-4).map(c => [c.phase, c.x]), [['down', 100], ['move', 200], ['move', 300], ['up', 350]]);
    for (let i = 0; i < 18; i++) { await command('down'); await command('up'); }
    await assert.rejects(command('down'), /操作过快/);
    assert.deepEqual(await command('up'), { accepted: true });
    now += 1000;
    await command('down'); await command('up');
    await assert.rejects(manager.command('local', 'admin', session.id, { type: 'refresh' }), /操作过快/);
  } finally { await manager.close(); }
});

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

test('only the verified plugin scope can reconnect once after the driver drops', async () => {
  process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'true';
  const drivers: { emit: (message: any) => void; exit: () => void; closed: boolean }[] = [];
  const manager = new BuyinBrowserLogins(async (emit, exit) => {
    const driver = { emit, exit, closed: false };
    drivers.push(driver);
    return { send() {}, async close() { driver.closed = true; } };
  }, Date.now, 'buyin', memoryBindings());
  const ready = (driver: typeof drivers[number]) => {
    driver.emit({ type: 'endpoint', endpoint: 'http://localhost:9222' });
    driver.emit({ type: 'state', status: 'ready' });
  };
  try {
    assert.equal((await manager.get('workspace', 'admin')).status, 'disconnected');
    assert.equal(drivers.length, 0);
    const first = await manager.start('workspace', 'admin');
    ready(drivers[0]);
    assert.equal((await manager.get('workspace', 'admin')).id, first.id);
    const lease = manager.acquire('workspace', 'admin');
    drivers[0].exit();
    assert.equal((await manager.get('workspace', 'admin')).id, first.id, 'do not replace a leased session');
    lease.release();
    assert.equal((await manager.get('workspace', 'other')).status, 'disconnected');
    assert.equal((await manager.get('another-workspace', 'admin')).status, 'disconnected');

    const replacements = await Promise.all([manager.get('workspace', 'admin'), manager.get('workspace', 'admin')]);
    assert.equal(replacements[0].status, 'starting');
    assert.notEqual(replacements[0].id, first.id);
    assert.equal(replacements[0].id, replacements[1].id);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drivers.length, 2);
    assert.equal(drivers[0].closed, true);
    ready(drivers[0]); // Late messages must not mark the replacement ready.
    assert.equal((await manager.get('workspace', 'admin')).status, 'starting');
    ready(drivers[1]);
    assert.equal((await manager.get('workspace', 'admin')).status, 'ready');

    drivers[1].exit();
    assert.equal((await manager.get('workspace', 'admin')).status, 'failed');
    assert.equal(drivers.length, 2, 'automatic recovery does not loop');
    await manager.cancel('workspace', 'admin', replacements[0].id);
    assert.equal((await manager.get('workspace', 'admin')).status, 'disconnected');
    assert.equal(drivers.length, 2);
  } finally {
    await manager.close();
  }
});
