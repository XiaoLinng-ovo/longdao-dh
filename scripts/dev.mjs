import { createServer as createHttpServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, watch } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { OwnedProcesses, assertFreePorts, atomicJson } from './public-test-site.mjs';
import { acquireWorkerLease } from './production-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const stateFile = join(root, '.local/runtime/source-development.json');
const apiPort = 4000, webPort = 5173, controlPort = 4201;
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const webOrigin = `http://127.0.0.1:${webPort}`;
const source = join(root, 'apps/server/src/index.ts');
const sourceDirectories = ['apps/server/src', 'packages/contracts', 'packages/domain'];

export function readSourceSnapshot(directory) {
  const snapshot = new Map();
  function visit(relative, isDirectory = false) {
    try {
      const path = join(directory, relative);
      if (isDirectory) {
        for (const entry of readdirSync(path, { withFileTypes: true })) {
          if (entry.isDirectory() || entry.isFile()) visit(`${relative}/${entry.name}`, entry.isDirectory());
        }
      } else {
        snapshot.set(relative, createHash('sha256').update(readFileSync(path)).digest('hex'));
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  for (const relative of sourceDirectories) visit(relative, true);
  visit('.env');
  return snapshot;
}

export function changedSourcePaths(previous, next) {
  return [...new Set([...previous.keys(), ...next.keys()])]
    .filter(path => previous.get(path) !== next.get(path)).sort();
}

function readState() {
  return existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null;
}

async function control(action) {
  const state = readState();
  if (!state || state.root !== root) throw Error('No development service registered for this workspace.');
  const response = await fetch(`http://127.0.0.1:${controlPort}/${action}`, {
    method: action === 'status' ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${state.token}` },
    signal: AbortSignal.timeout(action === 'stop' ? 180000 : 5000),
  });
  const body = await response.json();
  if (!response.ok) throw Error(body.error ?? 'Development control failed.');
  console.log(JSON.stringify(body, null, 2));
}

async function run() {
  const productionFile = join(root, '.local/runtime/production-service-4200.json');
  if (existsSync(productionFile)) {
    const production = JSON.parse(readFileSync(productionFile, 'utf8'));
    let running;
    try {
      const response = await fetch('http://127.0.0.1:4200/status', {
        headers: { authorization: `Bearer ${production.token}` }, signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) throw Error(`Production status returned ${response.status}`);
      running = await response.json();
    } catch (error) {
      if (error.name === 'TimeoutError' || !['ECONNREFUSED', 'ECONNRESET'].includes(error.cause?.code)) throw error;
    }
    if (running && running.phase !== 'stopped') throw Error('Stop the published service first: npm run service:stop');
  }
  await assertFreePorts([apiPort, webPort, controlPort]);
  process.env.VITE_API_MODE = 'server';
  process.env.VITE_API_BASE_URL = 'same-origin';
  const { createServer } = await import('vite');
  const owned = new OwnedProcesses();
  const state = { root, managerPid: process.pid, apiPid: null, phase: 'starting',
    mode: 'source-development', source, apiPort, webPort, controlPort, workers: true,
    token: randomBytes(32).toString('hex') };
  const visible = () => { const { token, ...value } = state; return value; };
  const save = () => atomicJson(stateFile, { ...state, updatedAt: new Date().toISOString() });
  let api, web, stopping = false, restarting = false, pending = false, debounce, stopPromise;
  let releaseWorkers = () => {};
  let sourceSnapshot = readSourceSnapshot(root);
  const watchers = [];

  async function startApi() {
    if (stopping) return;
    const envPath = join(root, '.env');
    const local = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
    const env = { ...local, ...process.env, HOST: '127.0.0.1', PORT: String(apiPort),
      ENABLE_WORKERS: 'true', ENABLE_VIDEO_DOWNLOADS: 'true', PUBLIC_TEST_RELEASE: 'source-development',
      WEB_ORIGIN: [...new Set([...(process.env.WEB_ORIGIN ?? local.WEB_ORIGIN ?? '').split(',').filter(Boolean),
        webOrigin, `http://localhost:${webPort}`])].join(',') };
    if (!env.DATABASE_URL || !env.REDIS_URL) throw Error('DATABASE_URL and REDIS_URL are required for full development mode.');
    api = owned.spawn(process.execPath, ['--import', 'tsx', source], {
      cwd: root, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    state.apiPid = api.pid;
    save();
    let spawnError;
    api.once('error', error => { spawnError = error; });
    api.on('exit', (code, signal) => {
      if (!stopping && !restarting) {
        state.phase = 'failed'; state.error = `API exited (${code ?? signal}); edit a source file to retry.`; save();
        console.error(state.error);
      }
    });
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (stopping) return;
      if (spawnError) throw spawnError;
      if (api.exitCode !== null || api.signalCode !== null) throw Error('Source API exited during startup; inspect its log.');
      try {
        const response = await fetch(`${apiOrigin}/api/health`, { signal: AbortSignal.timeout(2000) });
        const body = await response.json();
        if (response.ok && body.data?.database === 'connected' && body.data?.release === 'source-development') return;
      } catch { /* The source API is still starting. */ }
      await pause(300);
    }
    throw Error('Source API did not become healthy within 60 seconds.');
  }

  async function reload() {
    pending = true;
    if (restarting || stopping) return;
    restarting = true;
    let didRestart = false;
    try {
      while (pending && !stopping) {
        pending = false;
        const next = readSourceSnapshot(root);
        const changedFiles = changedSourcePaths(sourceSnapshot, next);
        if (!changedFiles.length && state.phase !== 'failed') continue;
        const startedAt = Date.now();
        didRestart = true; state.phase = 'restarting'; delete state.error;
        state.restartStartedAt = new Date(startedAt).toISOString();
        state.restartChangedFiles = changedFiles; save();
        console.log(`[dev] ${state.restartStartedAt} Source changed: ${changedFiles.join(', ') || 'retry after failure'}; draining API/workers.`);
        // Jobs may take minutes. Keep waiting instead of abandoning the restart.
        await owned.stop(api, { timeoutMs: Infinity });
        if (!stopping) {
          // Include edits made while workers drain in the next API, not a second restart.
          const latest = readSourceSnapshot(root);
          state.restartChangedFiles = changedSourcePaths(sourceSnapshot, latest);
          sourceSnapshot = latest; pending = false;
          await startApi();
          pending ||= changedSourcePaths(sourceSnapshot, readSourceSnapshot(root)).length > 0;
          state.lastRestartDurationMs = Date.now() - startedAt;
          console.log(`[dev] API healthy after ${state.lastRestartDurationMs}ms.`);
        }
      }
      if (!stopping && didRestart) { state.phase = 'ready'; save(); console.log(`[dev] Ready: ${webOrigin}`); }
    } catch (error) {
      if (!stopping) { state.phase = 'failed'; state.error = error.message; save(); console.error(error); }
    } finally { restarting = false; }
  }

  function stop() {
    if (stopPromise) return stopPromise;
    stopping = true;
    stopPromise = (async () => {
      state.phase = 'stopping'; save(); clearTimeout(debounce);
      for (const watcher of watchers) watcher.close();
      await web?.close();
      while (restarting) await pause(100);
      // Do not force-kill workers: their IPC handler drains in-flight work.
      await owned.stop(api, { timeoutMs: Infinity });
      releaseWorkers();
      state.phase = 'stopped'; save();
    })().catch(error => { stopPromise = undefined; throw error; });
    return stopPromise;
  }

  const manager = createHttpServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    if (req.headers.authorization !== `Bearer ${state.token}`) { res.writeHead(403).end('{"error":"FORBIDDEN"}'); return; }
    if (req.method === 'GET' && req.url === '/status') { res.end(JSON.stringify(visible())); return; }
    if (req.method !== 'POST' || req.url !== '/stop') { res.writeHead(404).end('{"error":"NOT_FOUND"}'); return; }
    try {
      await stop(); res.end(JSON.stringify(visible())); manager.close(); manager.closeIdleConnections();
    } catch (error) {
      state.phase = 'failed'; state.error = error.message; save();
      res.writeHead(500).end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((resolve, reject) => { manager.once('error', reject); manager.listen(controlPort, '127.0.0.1', resolve); });
  save();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    void stop().then(() => { manager.close(); manager.closeIdleConnections(); }).catch(console.error);
  });

  try {
    releaseWorkers = acquireWorkerLease(join(root, '.local/runtime'));
    await startApi();
    if (stopping) return;
    web = await createServer({ root: join(root, 'apps/web'), server: { host: '127.0.0.1', port: webPort, strictPort: true } });
    if (stopping) { await web.close(); return; }
    await web.listen();
    if (stopping) { await web.close(); return; }
    const changed = () => { clearTimeout(debounce); debounce = setTimeout(() => void reload(), 600); };
    for (const directory of sourceDirectories) {
      const path = join(root, directory);
      if (existsSync(path)) watchers.push(watch(path, { recursive: true }, changed));
    }
    watchers.push(watch(root, (_event, name) => { if (String(name) === '.env') changed(); }));
    for (const watcher of watchers) watcher.on('error', error => { state.phase = 'failed'; state.error = error.message; save(); console.error(error); });
    state.phase = 'ready'; save(); web.printUrls();
    changed();
    console.log('[dev] Current source API and workers enabled. Use npm run dev:stop to stop.');
  } catch (error) {
    try { await stop(); } finally { manager.close(); manager.closeIdleConnections(); }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = process.argv[2] ?? 'run';
  try {
    if (action === 'run') await run();
    else if (['status', 'stop'].includes(action)) await control(action);
    else throw Error('Use npm run dev, npm run dev:status, or npm run dev:stop.');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
