import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const listen = server => new Promise(resolvePort => server.listen(0, '127.0.0.1', () => resolvePort(server.address().port)));

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise(resolveClose => server.close(resolveClose));
  return port;
}

async function ready(url) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch { /* startup */ }
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  throw new Error('Gateway did not start');
}

test('public gateway isolates assets and streams API status, cookies and ranges', async t => {
  const upstream = createServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":{"status":"healthy"}}');
    } else if (req.url === '/api/range') {
      res.writeHead(206, { 'content-type': 'video/mp4', 'content-range': 'bytes 2-5/10', 'accept-ranges': 'bytes', 'set-cookie': ['first=1; Path=/', 'second=2; Path=/'] }).end('2345');
    } else if (req.url === '/api/v1/assets/images') {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const bytes = Buffer.concat(chunks);
        res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ byteSize: bytes.length,
          checksum: createHash('sha256').update(bytes).digest('hex'), mimeType: req.headers['content-type'], cookie: req.headers.cookie }));
      });
    } else if (req.url === '/api/echo') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ body, origin: req.headers.origin })));
    } else res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"missing"}');
  });
  const upstreamPort = await listen(upstream);
  t.after(() => upstream.close());
  const gatewayPort = await freePort();
  const process = spawn(processExec(), ['scripts/serve-public-web.mjs'], {
    cwd: root,
    env: { ...globalThis.process.env, PUBLIC_WEB_PORT: String(gatewayPort), PUBLIC_API_TARGET: 'http://127.0.0.1:' + upstreamPort },
    windowsHide: true,
    stdio: 'ignore',
  });
  t.after(async () => { if (process.exitCode === null) { process.kill(); await once(process, 'exit'); } });
  const base = 'http://127.0.0.1:' + gatewayPort;
  await ready(base + '/api/health');

  const page = await fetch(base + '/product-selection');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.ok(page.headers.get('x-public-web-build'));
  assert.equal((await fetch(base + '/.env')).status, 404);
  assert.equal((await fetch(base + '/src/main.tsx')).status, 404);
  assert.equal((await fetch(base + '/assets/missing.js')).status, 404);
  assert.equal((await fetch(base + '/api/missing')).status, 404);

  const index = await fetch(base);
  const jsPath = (await index.text()).match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(jsPath);
  const asset = await fetch(base + jsPath, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control'), /immutable/);
  assert.equal(asset.headers.get('content-encoding'), 'gzip');
  await asset.arrayBuffer();

  const range = await fetch(base + '/api/range', { headers: { range: 'bytes=2-5' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(range.headers.get('cache-control'), 'no-store');
  assert.deepEqual(range.headers.getSetCookie(), ['first=1; Path=/', 'second=2; Path=/']);
  assert.equal(await range.text(), '2345');
  const posted = await fetch(base + '/api/echo', { method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'text/plain' }, body: 'hello' });
  assert.equal(posted.status, 201);
  assert.deepEqual(await posted.json(), { body: 'hello', origin: 'https://example.test' });
  const image = Buffer.alloc(2 * 1024 * 1024, 0x7a); image.set([0xff, 0xd8, 0xff]);
  const uploaded = await fetch(base + '/api/v1/assets/images', { method: 'POST',
    headers: { 'content-type': 'image/jpeg', cookie: 'ld_session=fixture' }, body: image });
  assert.equal(uploaded.status, 201);
  assert.deepEqual(await uploaded.json(), { byteSize: image.length, checksum: createHash('sha256').update(image).digest('hex'), mimeType: 'image/jpeg', cookie: 'ld_session=fixture' });
});

function processExec() { return globalThis.process.execPath; }

test('explicit release serves missing old chunks only from the previous assets directory', async t => {
  const directory = await mkdtemp(resolve(tmpdir(), 'gateway-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const current = resolve(directory, 'current'), previous = resolve(directory, 'previous');
  await mkdir(resolve(current, 'assets'), { recursive: true });
  await mkdir(resolve(previous, 'assets'), { recursive: true });
  await writeFile(resolve(current, 'index.html'), '<html>current</html>');
  await writeFile(resolve(previous, 'assets/old-abcdefgh.js'), 'console.log("old");');
  await writeFile(resolve(previous, 'private.txt'), 'must not be served');
  const port = await freePort();
  const child = spawn(processExec(), ['scripts/serve-public-web.mjs'], { cwd: root, windowsHide: true,
    env: { ...globalThis.process.env, PUBLIC_WEB_PORT: String(port), PUBLIC_WEB_DIST: current, PUBLIC_WEB_PREVIOUS_DIST: previous },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(async () => { if (child.exitCode === null) { child.send({ type: 'public-test:shutdown' }); await once(child, 'exit'); } });
  const base = 'http://127.0.0.1:' + port;
  await ready(base);
  assert.equal(await (await fetch(base + '/assets/old-abcdefgh.js')).text(), 'console.log("old");');
  assert.equal((await fetch(base + '/private.txt')).status, 404);
  assert.equal((await fetch(base + '/assets/missing.js')).status, 404);
  assert.equal(await (await fetch(base)).text(), '<html>current</html>');
});

