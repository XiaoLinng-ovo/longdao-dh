import { createServer, request as httpRequest } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { createBrotliCompress, createGzip } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const activeBuild = resolve(root, '.local/public-web-active.json');
const build = existsSync(activeBuild) ? JSON.parse(readFileSync(activeBuild, 'utf8')) : null;
const dist = resolve(process.env.PUBLIC_WEB_DIST ?? build?.dist ?? resolve(root, 'apps/web/dist'));
const previousDist = process.env.PUBLIC_WEB_PREVIOUS_DIST ? resolve(process.env.PUBLIC_WEB_PREVIOUS_DIST)
  : process.env.PUBLIC_WEB_DIST ? null : build?.previous ? resolve(build.previous) : null;
const backend = new URL(process.env.PUBLIC_API_TARGET ?? 'http://127.0.0.1:4000');
const port = Number(process.env.PUBLIC_WEB_PORT ?? 4173);
if (!existsSync(join(dist, 'index.html'))) throw new Error('Missing web build; run npm run build:public-web');
if (backend.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname)) {
  throw new Error('PUBLIC_API_TARGET must be a loopback HTTP origin');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PUBLIC_WEB_PORT');

const types = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'], ['.woff', 'font/woff'], ['.map', 'application/json; charset=utf-8'],
]);
const textTypes = new Set(['.html', '.js', '.css', '.json', '.svg']);
const isInside = path => path === dist || (!relative(dist, path).startsWith('..' + sep) && relative(dist, path) !== '..' && !relative(dist, path).startsWith(sep));

async function serveStatic(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { res.writeHead(400).end(); return; }
  if (decoded.includes(String.fromCharCode(92)) || decoded.includes(String.fromCharCode(0)) || decoded.split('/').some(part => part.startsWith('.'))) {
    res.writeHead(404).end(); return;
  }
  const asset = decoded.startsWith('/assets/');
  const fallback = !asset && !extname(decoded);
  const candidate = resolve(dist, '.' + decoded);
  if (!isInside(candidate)) { res.writeHead(404).end(); return; }
  let path = candidate;
  if (!existsSync(path) || !statSync(path).isFile()) {
    if (asset && previousDist && existsSync(previousDist)) {
      const older = resolve(previousDist, '.' + decoded);
      if (older.startsWith(previousDist + sep) && existsSync(older) && statSync(older).isFile() && (await realpath(older)).startsWith(previousDist + sep)) {
        path = older;
      }
    }
  }
  if (!existsSync(path) || !statSync(path).isFile()) {
    if (!fallback) { res.writeHead(404).end(); return; }
    path = join(dist, 'index.html');
  }
  const canonical = await realpath(path);
  if (!isInside(canonical) && !(asset && previousDist && canonical.startsWith(previousDist + sep))) { res.writeHead(404).end(); return; }
  const type = extname(path);
  const size = statSync(path).size;
  const headers = {
    'content-type': types.get(type) ?? 'application/octet-stream',
    'cache-control': asset && /-[a-zA-Z0-9_-]{8,}\./.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'x-public-web-build': basename(dist),
  };
  const accept = req.headers['accept-encoding'] ?? '';
  const compress = textTypes.has(type) && size > 1024 && /\bbr\b/.test(accept) ? 'br'
    : textTypes.has(type) && size > 1024 && /\bgzip\b/.test(accept) ? 'gzip' : null;
  if (textTypes.has(type)) headers.vary = 'Accept-Encoding';
  if (compress) headers['content-encoding'] = compress;
  else headers['content-length'] = size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = createReadStream(path);
  if (compress === 'br') pipeline(stream, createBrotliCompress(), res, () => {});
  else if (compress === 'gzip') pipeline(stream, createGzip(), res, () => {});
  else pipeline(stream, res, () => {});
}

function proxyApi(req, res) {
  const target = new URL(req.url, backend);
  const headers = { ...req.headers, host: backend.host };
  delete headers.connection;
  delete headers['proxy-authorization'];
  const upstream = httpRequest(target, { method: req.method, headers }, response => {
    if (res.destroyed) { response.destroy(); return; }
    const responseHeaders = { ...response.headers };
    delete responseHeaders.connection;
    delete responseHeaders['transfer-encoding'];
    responseHeaders['cache-control'] = 'no-store';
    res.writeHead(response.statusCode ?? 502, responseHeaders);
    pipeline(response, res, () => {});
  });
  upstream.on('error', error => {
    console.error('API proxy failed:', error);
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(res.headersSent ? undefined : JSON.stringify({ data: null, error: { code: 'UPSTREAM_UNAVAILABLE', message: 'API temporarily unavailable' } }));
  });
  res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
  pipeline(req, upstream, error => { if (error && !res.destroyed) upstream.destroy(error); });
}

const server = createServer((req, res) => {
  if (!['GET', 'HEAD'].includes(req.method) && !req.url?.startsWith('/api/')) {
    res.writeHead(405, { allow: 'GET, HEAD' }).end(); return;
  }
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400).end(); return; }
  if (url.pathname === '/__runtime.json') {
    const body = JSON.stringify({ buildId: basename(dist) });
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
      'x-content-type-options': 'nosniff',
    }).end(body);
    return;
  }
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) { proxyApi(req, res); return; }
  serveStatic(req, res, url.pathname).catch(error => {
    console.error('Static request failed:', error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

const upgradeSockets = new Set();
server.on('upgrade', (req, socket, head) => {
  const allowed = /^\/api\/v1\/buyin-plugin-desktop\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/socket$/i;
  if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' || !allowed.test(req.url ?? '')) {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const headers = { ...req.headers, host: backend.host, connection: 'Upgrade' };
  delete headers['proxy-authorization'];
  const upstream = httpRequest(new URL(req.url, backend), { headers, agent: false });
  upgradeSockets.add(socket);
  socket.on('error', () => socket.destroy());
  socket.on('close', () => { upgradeSockets.delete(socket); upstream.destroy(); });
  const finish = (status) => socket.end(`HTTP/1.1 ${status} Upgrade Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  upstream.setTimeout(8000, () => upstream.destroy());
  upstream.on('error', () => finish(502));
  upstream.on('response', response => { response.resume(); finish(response.statusCode ?? 502); });
  upstream.on('upgrade', (response, remote, remoteHead) => {
    remote.setTimeout(0);
    remote.on('error', () => socket.destroy());
    remote.on('close', () => socket.destroy());
    socket.on('close', () => remote.destroy());
    if (socket.destroyed) { remote.destroy(); return; }
    let handshake = 'HTTP/1.1 101 Switching Protocols\r\n';
    for (let index = 0; index < response.rawHeaders.length; index += 2) {
      handshake += `${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}\r\n`;
    }
    socket.write(handshake + '\r\n');
    if (remoteHead.length) socket.write(remoteHead);
    if (head.length) remote.write(head);
    socket.pipe(remote).pipe(socket);
  });
  upstream.end();
});
server.listen(port, process.env.PUBLIC_WEB_HOST ?? '127.0.0.1', () => console.log('Public web listening at http://127.0.0.1:' + port));

process.on('message', message => {
  if (message?.type === 'public-test:shutdown') {
    for (const socket of upgradeSockets) socket.destroy();
    server.close(() => process.exit(0));
    server.closeIdleConnections();
  }
});

