import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { assertLoopbackListener, checkRfb, deploy, parseOptions } from '../scripts/deploy-buyin-plugin-desktop.mjs';

const tcp = (...rows) => ['sl local_address rem_address st', ...rows.map((address, index) => `${index}: ${address} 00000000:0000 0A`)].join('\n');

test('accepts only explicit modes, bounded ports and valid Compose service names', () => {
  assert.deepEqual(parseOptions(['apply', '--project-dir=/srv/app', '--file=base.yml', '--file=site.yml', '--api=backend', '--port=5910']), {
    mode: 'apply', api: 'backend', port: '5910', compose: ['--project-directory', '/srv/app', '-f', 'base.yml', '-f', 'site.yml'],
  });
  for (const args of [[], ['simulate'], ['apply', '--api=-danger'], ['check', '--port=99999'], ['check', '--port=0'], ['apply', '--unknown=x']]) {
    assert.throws(() => parseOptions(args));
  }
});

test('requires a private IPv4 loopback listener and rejects public IPv4 and IPv6 binds', () => {
  const local = tcp('0100007F:170C');
  assert.doesNotThrow(() => assertLoopbackListener(local, tcp('00000000000000000000000001000000:170C'), '5900'));
  assert.throws(() => assertLoopbackListener(tcp(), tcp(), '5900'), /NOT_LISTENING/);
  assert.throws(() => assertLoopbackListener(tcp('0100007F:170C', '00000000:170C'), tcp(), '5900'), /NOT_LOOPBACK_ONLY/);
  assert.throws(() => assertLoopbackListener(local, tcp('00000000000000000000000000000000:170C'), '5900'), /NOT_LOOPBACK_ONLY/);
});

test('probes raw RFB without opening a desktop session and rejects a password-only endpoint', async () => {
  async function probe(banner, security, expectError) {
    const server = createServer(socket => {
      socket.write(banner.slice(0, 6));
      setImmediate(() => { if (!socket.destroyed) socket.write(banner.slice(6)); });
      socket.once('data', () => socket.write(security));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const result = checkRfb(server.address().port);
      if (expectError) await assert.rejects(result, expectError); else await result;
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
  await probe('RFB 003.008\n', Buffer.from([2, 2, 1]));
  await probe('RFB 003.003\n', Buffer.from([0, 0, 0, 1]));
  await probe('RFB 003.008\n', Buffer.from([1, 2]), /UNSUPPORTED_AUTHENTICATION/);
  await probe('HTTP/1.1 200 OK\r\n', Buffer.alloc(0), /NOT_RAW_RFB/);
});

test('check is read-only and apply restarts only the API after successful preflight', async () => {
  const calls = [];
  const run = (args, options) => {
    calls.push(args);
    if (args[0] === 'ps') return 'container-id\n';
    if (args[0] === 'exec') {
      assert.match(options.input, /await inspectInsideApi/);
      return 'OK';
    }
    assert.deepEqual(args, ['restart', 'api']);
    return '';
  };
  const tools = { run, log() {} };
  await deploy(parseOptions(['check']), tools);
  assert.deepEqual(calls.map(args => args[0] === 'exec' ? args.at(-1) : args[0]), ['ps', 'check']);
  calls.length = 0;
  await deploy(parseOptions(['apply']), tools);
  assert.deepEqual(calls.map(args => args[0] === 'exec' ? args.at(-1) : args[0]), ['ps', 'apply', 'restart', 'ready']);
  calls.length = 0;
  await assert.rejects(deploy(parseOptions(['apply']), { ...tools, run(args) {
    calls.push(args);
    if (args[0] === 'ps') return 'container-id';
    throw Error('WAIT_FOR_ACTIVE_BUYIN_COLLECTION');
  } }), /WAIT_FOR_ACTIVE/);
  assert.deepEqual(calls.map(args => args[0]), ['ps', 'exec']);
});
