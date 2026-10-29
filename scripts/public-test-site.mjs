import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = fileURLToPath(import.meta.url);
const runtime = join(root, '.local/runtime');
const stateFile = join(runtime, 'public-test-site.json');
const originFile = join(runtime, 'public-web-origin.json');
const pause = ms => new Promise(resolveWait => setTimeout(resolveWait, ms));
const run = promisify(execFile);

export function quickTunnelOrigin(text) {
  return text.match(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com(?=[\s/]|$)/)?.[0] ?? null;
}

export function atomicJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const next = path + '.' + randomUUID() + '.tmp';
  writeFileSync(next, JSON.stringify(value, null, 2) + '\n');
  renameSync(next, path);
}

export async function assertFreePorts(ports) {
  for (const port of ports) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid managed port: ' + port);
    const socket = createTcpServer();
    await new Promise((done, reject) => {
      socket.once('error', () => reject(new Error(`Port ${port} is already in use. Existing services are not owned by this launcher and will NOT be stopped. Close the original project service manually before the first managed start.`)));
      socket.listen(port, '127.0.0.1', () => socket.close(done));
    });
  }
}

export class OwnedProcesses {
  #children = new Set();
  spawn(command, args, options = {}) {
    const child = spawn(command, args, { ...options, windowsHide: true });
    this.#children.add(child);
    child.on('error', error => console.error('Managed child failed:', error.message));
    return child;
  }
  async stop(child, { tunnel = false, timeoutMs = 90000 } = {}) {
    if (!child) return;
    if (!this.#children.has(child)) throw new Error('Refusing to stop an unowned process');
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (tunnel) child.kill('SIGTERM');
    else if (child.connected) child.send({ type: 'public-test:shutdown' });
    else throw new Error('Owned service has no graceful shutdown channel');
    const deadline = Date.now() + timeoutMs;
    while (child.exitCode === null && child.signalCode === null) {
      if (Date.now() >= deadline) throw new Error('Service is still draining active work; it was NOT force-killed. Wait and check status before retrying.');
      await pause(100);
    }
  }
}

export async function verifySite(origin, expectedRelease, publicOrigin = false, expectedBuild) {
  const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(10000) });
  const body = await response.json();
  if (!response.ok || body.data?.database !== 'connected' || body.data?.release !== expectedRelease ||
      !body.data?.capabilities?.productImageUpload || !body.data?.capabilities?.dynamicPublicOrigin) throw new Error('Updated API capabilities/database/release check failed at ' + origin);
  const page = await fetch(origin + '/', { signal: AbortSignal.timeout(10000) });
  if (!page.ok || !(await page.text()).includes('<html')) throw new Error('Web page check failed at ' + origin);
  if (expectedBuild && page.headers.get('x-public-web-build') !== expectedBuild) throw new Error('The gateway is still serving a different frontend build');
  if (publicOrigin) {
    const preflight = await fetch(origin + '/api/v1/assets/images', { method: 'OPTIONS', signal: AbortSignal.timeout(10000),
      headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
    if (preflight.status !== 204 || preflight.headers.get('access-control-allow-origin') !== origin) throw new Error('Automatic origin registration check failed');
  }
}

async function waitUntil(check, milliseconds = 60000) {
  const deadline = Date.now() + milliseconds; let last;
  do { try { return await check(); } catch (error) { last = error; await pause(500); } } while (Date.now() < deadline);
  throw last;
}

function readState() { try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return null; } }
function visibleState(state) {
  const { token, ...visible } = state;
  return visible;
}
async function requestManager(state, action) {
  if (state.root !== root || !Number.isInteger(state.controlPort)) throw new Error('Managed state belongs to a different workspace');
  const response = await fetch('http://127.0.0.1:' + state.controlPort + '/' + action, {
    method: action === 'status' ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + state.token },
    signal: AbortSignal.timeout(action === 'status' ? 3000 : 300000),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? 'Managed operation failed');
  return body;
}

export async function supervise(options = {}) {
  const localRuntime = options.runtimeDirectory ?? runtime;
  const stateFile = join(localRuntime, 'public-test-site.json');
  const originFile = join(localRuntime, 'public-web-origin.json');
  if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
  const apiPort = Number(options.apiPort ?? process.env.PUBLIC_TEST_API_PORT ?? process.env.PORT ?? 4000);
  const webPort = Number(options.webPort ?? process.env.PUBLIC_TEST_WEB_PORT ?? 4173);
  const controlPort = Number(options.controlPort ?? process.env.PUBLIC_TEST_CONTROL_PORT ?? 4199);
  const enableWorkers = options.enableWorkers ?? (process.env.PUBLIC_TEST_ENABLE_WORKERS ?? process.env.ENABLE_WORKERS ?? 'true') === 'true';
  const enableVideoDownloads = options.enableVideoDownloads ?? (process.env.PUBLIC_TEST_ENABLE_VIDEO_DOWNLOADS ?? process.env.ENABLE_VIDEO_DOWNLOADS ?? 'true') !== 'false';
  if (new Set([apiPort, webPort, controlPort]).size !== 3) throw new Error('Managed ports must be distinct');
  await assertFreePorts([apiPort, webPort, controlPort]);
  // Let Windows resolve the executable through PATH. Resolving an absolute path
  // through PowerShell can corrupt non-ASCII usernames before spawn receives it.
  const cloudflared = options.tunnelExecutable || process.env.CLOUDFLARED_PATH?.trim() || (process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  const state = { root, managerPid: process.pid, controlPort, apiPort, webPort, token: randomBytes(32).toString('hex'),
    instance: randomUUID(), phase: 'starting', origin: null, release: null, error: null,
    workerMode: enableWorkers ? 'managed' : 'external-existing-service' };
  const owned = new OwnedProcesses();
  let api, web, tunnel, busy = true, stopping = false;
  const save = () => {
    Object.assign(state, { apiPid: api?.pid ?? null, webPid: web?.pid ?? null, tunnelPid: tunnel?.pid ?? null, updatedAt: new Date().toISOString() });
    atomicJson(stateFile, state);
  };
  function watchExit(child, name) {
    child.once('exit', (code, signal) => {
      if (state.phase !== 'ready') return;
      state.phase = 'failed'; state.error = `${name} exited unexpectedly (${code ?? signal})`; save();
    });
    return child;
  }
  const logDirectory = join(localRuntime, 'public-test-' + new Date().toISOString().replaceAll(/[:.]/g, '-'));
  mkdirSync(logDirectory, { recursive: true });
  state.logDirectory = logDirectory;
  function launch(name, executable, args, env, ipc = false) {
    const out = openSync(join(logDirectory, name + '.out.log'), 'a'), err = openSync(join(logDirectory, name + '.err.log'), 'a');
    try { return watchExit(owned.spawn(executable, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', out, err, ...(ipc ? ['ipc'] : [])] }), name); }
    finally { closeSync(out); closeSync(err); }
  }
  async function build() {
    state.phase = 'building'; save();
    if (options.build) return options.build();
    await run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'apps/server/tsconfig.json'), '--noEmit'], { cwd: root, windowsHide: true });
    await run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'apps/web/tsconfig.json'), '--noEmit'], { cwd: root, windowsHide: true });
    const result = await run(process.execPath, [join(root, 'scripts/build-public-web.mjs')], { cwd: root, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    console.log(result.stdout);
  }
  async function startServices() {
    // The supervisor stays alive across updates; reload the workspace env so
    // newly spawned API processes receive DATABASE_URL and worker flags.
    if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
    state.phase = 'starting-services'; state.release = randomUUID(); save();
    const activeBuild = options.buildDirectory ? { dist: options.buildDirectory } : JSON.parse(readFileSync(join(root, '.local/public-web-active.json'), 'utf8'));
    state.build = basename(activeBuild.dist);
    api = launch('api', process.execPath, ['--import', 'tsx', join(root, 'apps/server/src/index.ts')], {
      HOST: '127.0.0.1', PORT: String(apiPort), PUBLIC_WEB_ORIGIN_FILE: originFile, PUBLIC_TEST_RELEASE: state.release,
      ENABLE_WORKERS: String(enableWorkers), ENABLE_VIDEO_DOWNLOADS: String(enableVideoDownloads),
    }, true);
    web = launch('web', process.execPath, [join(root, 'scripts/serve-public-web.mjs')], {
      PUBLIC_WEB_PORT: String(webPort), PUBLIC_API_TARGET: 'http://127.0.0.1:' + apiPort, PUBLIC_WEB_DIST: activeBuild.dist,
    }, true);
    save();
    await waitUntil(() => verifySite('http://127.0.0.1:' + webPort, state.release, false, state.build));
  }
  async function startTunnel() {
    state.phase = 'starting-tunnel'; save();
    const err = openSync(join(logDirectory, 'tunnel.err.log'), 'a');
    let output = '', allocated = null;
    tunnel = watchExit(owned.spawn(cloudflared, options.tunnelArguments ?? ['tunnel', '--url', 'http://127.0.0.1:' + webPort, '--no-autoupdate'], {
      cwd: root, stdio: ['ignore', 'ignore', 'pipe'],
    }), 'tunnel');
    tunnel.stderr.on('data', chunk => {
      writeFileSync(err, chunk);
      output = (output + chunk.toString()).slice(-16384);
      allocated ??= quickTunnelOrigin(output);
    });
    tunnel.once('close', () => closeSync(err));
    await waitUntil(async () => { if (!allocated) throw new Error('Waiting for the managed tunnel address'); return allocated; });
    atomicJson(originFile, { origin: allocated, instance: state.instance, updatedAt: new Date().toISOString() });
    state.origin = allocated; save();
  }
  async function checkPublic() {
    await waitUntil(() => verifySite(state.origin, state.release, true, state.build), 90000);
    state.phase = 'ready'; state.error = null; save();
  }
  async function stopServices() { await owned.stop(api); await owned.stop(web); }
  function removeOrigin() {
    try { if (JSON.parse(readFileSync(originFile, 'utf8')).instance === state.instance) unlinkSync(originFile); } catch { /* not our registration */ }
  }
  const control = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json'); response.setHeader('cache-control', 'no-store');
    if (request.headers.authorization !== 'Bearer ' + state.token) { response.writeHead(403).end('{"error":"FORBIDDEN"}'); return; }
    const action = request.url?.slice(1);
    if (request.method === 'GET' && action === 'status') { response.end(JSON.stringify(visibleState(state))); return; }
    if (request.method !== 'POST' || !['update', 'reconnect', 'stop'].includes(action)) { response.writeHead(404).end('{"error":"NOT_FOUND"}'); return; }
    if (busy) { response.writeHead(409).end('{"error":"Another operation is already running"}'); return; }
    busy = true;
    try {
      if (action === 'update') { await build(); state.phase = 'draining'; save(); await stopServices(); await startServices(); await checkPublic(); }
      if (action === 'reconnect') { state.phase = 'reconnecting'; save(); await owned.stop(tunnel, { tunnel: true }); await startTunnel(); await checkPublic(); }
      if (action === 'stop') {
        state.phase = 'stopping'; save(); await stopServices(); await owned.stop(tunnel, { tunnel: true }); removeOrigin();
        state.phase = 'stopped'; stopping = true; save();
      }
      response.end(JSON.stringify(visibleState(state)));
      if (stopping) { control.close(); control.closeIdleConnections(); }
    } catch (error) {
      state.phase = 'failed'; state.error = error.message; save(); response.writeHead(500).end(JSON.stringify({ error: error.message }));
    } finally { busy = false; }
  });
  await new Promise((done, reject) => { control.once('error', reject); control.listen(controlPort, '127.0.0.1', done); });
  save();
  try { await build(); await startServices(); await startTunnel(); await checkPublic(); }
  catch (error) {
    state.phase = 'failed'; state.error = error.message; save();
    // Only handles spawned by this supervisor can be stopped, never existing services.
    try { await stopServices(); await owned.stop(tunnel, { tunnel: true }); } catch (cleanup) { console.error(cleanup.message); }
    removeOrigin(); control.close(); control.closeIdleConnections(); throw error;
  } finally { busy = false; }
  return visibleState(state);
}

export async function main(action = process.argv[2] ?? 'start') {
  if (action === '--supervise') return supervise();
  if (!['start', 'status', 'update', 'reconnect', 'stop'].includes(action)) throw new Error('Use start, status, update, reconnect, or stop');
  const existing = readState();
  if (existing) {
    try {
      const status = await requestManager(existing, 'status');
      console.log(JSON.stringify(action === 'start' || action === 'status' ? status : await requestManager(existing, action), null, 2)); return;
    } catch (error) { if (action !== 'start') throw error; }
  } else if (action !== 'start') throw new Error('No managed test site is running');
  if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
  await assertFreePorts([Number(process.env.PUBLIC_TEST_API_PORT ?? process.env.PORT ?? 4000), Number(process.env.PUBLIC_TEST_WEB_PORT ?? 4173), Number(process.env.PUBLIC_TEST_CONTROL_PORT ?? 4199)]);
  mkdirSync(runtime, { recursive: true });
  const output = openSync(join(runtime, 'public-test-supervisor.out.log'), 'a'), error = openSync(join(runtime, 'public-test-supervisor.err.log'), 'a');
  const child = spawn(process.execPath, [script, '--supervise'], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', output, error] });
  closeSync(output); closeSync(error); child.unref();
  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    const next = readState();
    if (next?.managerPid === child.pid) {
      if (next.phase === 'failed') throw new Error(next.error);
      try { const status = await requestManager(next, 'status'); if (status.phase === 'ready') { console.log(JSON.stringify(status, null, 2)); return; } } catch { /* startup */ }
    }
    await pause(500);
  }
  throw new Error('Managed startup is not ready yet. Check npm run test-site:status and supervisor logs.');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
