import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { OwnedProcesses, assertFreePorts, atomicJson, quickTunnelOrigin, verifySite } from '../scripts/public-test-site.mjs';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

test('extracts only an exact Quick Tunnel origin, not arbitrary URLs or hostname suffixes', () => {
  assert.equal(quickTunnelOrigin('INF | https://test-site-example.trycloudflare.com |'), 'https://test-site-example.trycloudflare.com');
  for (const text of ['http://test.trycloudflare.com', 'https://test.trycloudflare.com.evil.test', 'https://*.trycloudflare.com',
    'https://test.trycloudflare.com:9000', 'https://example.com', 'https://test.trycloudflare.com@evil.test']) assert.equal(quickTunnelOrigin(text), null);
});

test('refuses occupied ports without stopping or changing the existing service', async () => {
  const server = createServer((_req, res) => res.end('existing-service'));
  const port = await listen(server);
  try {
    await assert.rejects(assertFreePorts([port]), /will NOT be stopped/);
    assert.equal(await (await fetch('http://127.0.0.1:' + port)).text(), 'existing-service');
    await assert.rejects(assertFreePorts([80]), /Invalid managed port/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('writes runtime registration atomically and replaces the previous origin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-site-state-')), path = join(dir, 'origin.json');
  try {
    atomicJson(path, { origin: 'https://first.trycloudflare.com' });
    atomicJson(path, { origin: 'https://second.trycloudflare.com' });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { origin: 'https://second.trycloudflare.com' });
  } finally { rmSync(dir, { recursive: true }); }
});

test('ownership checks refuse arbitrary processes before attempting shutdown', async () => {
  const owned = new OwnedProcesses(); let touched = false;
  await assert.rejects(owned.stop({ pid: 1234, send() { touched = true; }, kill() { touched = true; } }), /unowned process/);
  assert.equal(touched, false);
});

test('owned services exit through IPC, without force-killing or affecting other processes', async () => {
  const owned = new OwnedProcesses();
  const child = owned.spawn(process.execPath, ['-e', "process.on('message',m=>{if(m.type==='public-test:shutdown')setTimeout(()=>process.exit(0),20)});process.send('ready')"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  await once(child, 'message');
  await owned.stop(child, { timeoutMs: 5000 });
  assert.equal(child.exitCode, 0); assert.equal(child.killed, false);
});

test('a busy service is not force-killed when graceful drain times out', async () => {
  const owned = new OwnedProcesses();
  const child = owned.spawn(process.execPath, ['-e', "process.on('message',m=>{if(m.type==='fixture:exit')process.exit(0)});process.send('ready')"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  await once(child, 'message');
  try {
    await assert.rejects(owned.stop(child, { timeoutMs: 20 }), /NOT force-killed/);
    assert.equal(child.exitCode, null); assert.equal(child.killed, false);
  } finally { const exited = once(child, 'exit'); child.send({ type: 'fixture:exit' }); await exited; }
});

test('smoke checks verify the actual API release, database, frontend build and allowed origin', async () => {
  let release = 'new-release', build = 'new-build', allow = true;
  const server = createServer((req, res) => {
    if (req.url === '/api/health') return res.setHeader('content-type', 'application/json').end(JSON.stringify({ data: {
      database: 'connected', release, capabilities: { productImageUpload: true, dynamicPublicOrigin: true },
    } }));
    if (req.method === 'OPTIONS') { if (allow) res.setHeader('access-control-allow-origin', req.headers.origin); return res.writeHead(204).end(); }
    res.setHeader('x-public-web-build', build).end('<html></html>');
  });
  const origin = 'http://127.0.0.1:' + await listen(server);
  try {
    await verifySite(origin, 'new-release', true, 'new-build');
    release = 'old-release'; await assert.rejects(verifySite(origin, 'new-release'), /release check failed/);
    release = 'new-release'; build = 'old-build'; await assert.rejects(verifySite(origin, 'new-release', false, 'new-build'), /different frontend build/);
    build = 'new-build'; allow = false; await assert.rejects(verifySite(origin, 'new-release', true), /origin registration check failed/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
