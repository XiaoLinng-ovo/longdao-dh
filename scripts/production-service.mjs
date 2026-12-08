import { loadRuntimeConfig } from '@longdao/runtime-config';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes,createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, openSync, closeSync, statfsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OwnedProcesses, assertFreePorts, atomicJson, verifySite } from './public-test-site.mjs';
import { RestartBudget, acquireWorkerLease, rotateClosedLog, createBoundedLog, inspectServiceHealth } from './production-runtime.mjs';
import { verifyRelease } from './production-artifacts.mjs';
import { verifyReleaseAdmission } from './production-release-gate.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = join(root, '.local/runtime');
const args = process.argv.slice(2);
const value = key => args.find(arg => arg.startsWith('--' + key + '='))?.slice(key.length + 3);
const controlPort = Number(value('control-port') ?? 4200);
const stateFile = join(runtime, 'production-service-' + controlPort + '.json');
const pause = ms => new Promise(done => setTimeout(done, ms));
const readState = () => existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null;
const visible = ({ token, ...state }) => state;
async function readRelease() {
  let manifestPath=resolve(value('manifest')??join(root,'.local/production-active.json'));
  let parsed=JSON.parse(readFileSync(manifestPath,'utf8'));
  const pointer=parsed.version===3?parsed:null;
  if(pointer){
    if(typeof pointer.manifestPath!=='string'||typeof pointer.gatePath!=='string')throw Error('INVALID_ACTIVE_RELEASE_POINTER');
    manifestPath=resolve(root,pointer.manifestPath);
    parsed=JSON.parse(readFileSync(manifestPath,'utf8'));
    if(parsed.version!==2)throw Error('VERIFIED_ARTIFACT_REQUIRED');
  }
  const release=parsed.version===2?await verifyRelease(manifestPath,{projectRoot:root}):parsed;
  if(parsed.version===2&&value('workers')!=='false')await verifyReleaseAdmission(release,value('gate')??(pointer?resolve(root,pointer.gatePath):undefined));
  return {release,manifestPath};
}

async function request(state, action) {
  const response = await fetch('http://127.0.0.1:' + controlPort + '/' + action, {
    method: action === 'status' ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + state.token }, signal: AbortSignal.timeout(action === 'stop' ? 180000 : 3000),
  });
  const body = await response.json();
  if (!response.ok) throw Error(body.error ?? 'SERVICE_CONTROL_FAILED');
  return body;
}

async function supervise() {
  await loadRuntimeConfig(root);
  const {release,manifestPath}=await readRelease();
  const apiPort = Number(value('api-port') ?? 4012), webPort = Number(value('web-port') ?? 4173);
  if (new Set([apiPort, webPort, controlPort]).size !== 3) throw Error('PORTS_MUST_BE_DISTINCT');
  for (const path of [release.serverEntry, join(release.webDist, 'index.html')]) {
    if (!existsSync(path)) throw Error('RELEASE_ARTIFACT_MISSING');
  }
  await assertFreePorts([apiPort, webPort, controlPort]);
  const directory = join(runtime, release.id + '-' + controlPort);
  mkdirSync(directory, { recursive: true });
  const owned = new OwnedProcesses();
  const state = { root, managerPid: process.pid, token: randomBytes(32).toString('hex'),
    phase: 'starting', release: release.id, build: release.webDist.split(/[\\/]/).at(-1),
    manifestPath, apiPort, webPort, controlPort, workers: value('workers') !== 'false' && process.env.ENABLE_WORKERS === 'true', directory };
  const runtimeIssues = new Set();
  const save = () => {
    try { atomicJson(stateFile, { ...state, updatedAt: new Date().toISOString() }); delete state.persistenceError; return true; }
    catch {
      if (!state.persistenceError) console.error('STATE_WRITE_FAILED: service status remains available through the control port');
      state.persistenceError = 'STATE_WRITE_FAILED'; return false;
    }
  };
  const releaseWorkers = state.workers ? acquireWorkerLease(runtime) : () => {};
  const budgets = new Map(), recovering = new Set();
  let monitor, stopping = false;
  async function waitForHealth() {
    const deadline = Date.now() + 60000; let last;
    do {
      if(stopping)throw Error('SERVICE_STOPPING');
      try {
        await verifySite('http://127.0.0.1:' + webPort, release.id, false, state.build);
        if(state.workers){
          const response=await fetch('http://127.0.0.1:'+apiPort+'/api/ready',{signal:AbortSignal.timeout(8000)});
          const body=await response.json();
          if(!response.ok||!body.data?.ready||body.data?.release!==release.id)throw Error('APPLICATION_NOT_READY');
        }
        return;
      }
      catch(error){last=error;await pause(500);}
    }while(Date.now()<deadline);
    throw last;
  }
  async function recover(name, script, env) {
    if(stopping||recovering.has(name)||state.phase==='failed')return;
    recovering.add(name);state.phase='recovering';save();
    const budget=budgets.get(name)??new RestartBudget();budgets.set(name,budget);
    try {
      while(!stopping&&state.phase!=='failed'){
        const delay=budget.next();if(delay===null)throw Error(name.toUpperCase()+'_RESTART_BUDGET_EXHAUSTED');
        state.recovery={service:name,retryAt:new Date(Date.now()+delay).toISOString()};save();await pause(delay);
        if(stopping||state.phase==='failed')return;
        const child=launch(name,script,env);
        if(name==='api'){api=child;state.apiPid=child.pid;}else{web=child;state.webPid=child.pid;}save();
        try{await waitForHealth();if(child.exitCode!==null||child.signalCode!==null)throw Error('RECOVERY_CHILD_EXITED');break;}
        catch(error){if(stopping)return;await owned.stop(child);}
      }
      recovering.delete(name);
      if(!stopping&&state.phase!=='failed'){state.phase=recovering.size?'recovering':'ready';delete state.error;delete state.recovery;save();}
    }catch(error){state.phase='failed';state.error=error.message;save();}
    finally{recovering.delete(name);}
  }
  function launch(name, script, env) {
    let out, err;
    try {
      out = createBoundedLog(join(directory, name + '.out.log'));
      err = createBoundedLog(join(directory, name + '.err.log'));
      const child = owned.spawn(process.execPath, [script, ...(name === 'api' && !state.workers ? ['--disable-workers'] : [])], { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      const record=(log,bytes)=>{try{log.write(bytes);}catch{try{log.close();}catch{}runtimeIssues.add('LOG_WRITE_FAILED');state.health={status:'attention',issues:[...runtimeIssues],checkedAt:new Date().toISOString()};save();}};
      child.stdout.on('data',bytes=>record(out,bytes));child.stderr.on('data',bytes=>record(err,bytes));
      child.once('close',()=>{out.close();err.close();});
      child.on('exit', (code, signal) => {
        if (!stopping && ['ready','recovering'].includes(state.phase)) {
          state.error = name + ' exited: ' + (code ?? signal);save();void recover(name,script,env);
        }
      });
      return child;
    } catch(error) { out?.close(); err?.close(); throw error; }
  }
  let api, web;
  let shutdownPromise;
  const shutdown = () => {
    if (shutdownPromise) return shutdownPromise;
    stopping=true;clearInterval(monitor);state.phase='stopping';save();
    shutdownPromise=(async()=>{
      try {
        await owned.stop(web);await owned.stop(api);releaseWorkers();state.phase='stopped';save();
        control.close();control.closeIdleConnections();
      } catch(error) { state.phase='failed';state.error=error.message;save();throw error; }
    })();
    return shutdownPromise;
  };
  const control = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store');
    if (req.headers.authorization !== 'Bearer ' + state.token) { res.writeHead(403).end('{"error":"FORBIDDEN"}'); return; }
    if (req.method === 'GET' && req.url === '/status') { res.end(JSON.stringify(visible(state))); return; }
    if (req.method !== 'POST' || req.url !== '/stop' || state.phase === 'stopping') { res.writeHead(409).end('{"error":"INVALID_OPERATION"}'); return; }
    try {
      await shutdown();res.end(JSON.stringify(visible(state)));
    } catch (error) { state.phase = 'failed'; state.error = error.message; save(); res.writeHead(500).end(JSON.stringify({ error: error.message })); }
  });
  const onSignal = () => { void shutdown().catch(()=>{console.error('GRACEFUL_SHUTDOWN_FAILED: children were not force-killed');process.exitCode=1;}); };
  process.once('SIGTERM',onSignal);process.once('SIGINT',onSignal);
  try {
    await new Promise((done, reject) => { control.once('error', reject); control.listen(controlPort, '127.0.0.1', done); });
    if(!save())throw Error('INITIAL_STATE_WRITE_FAILED');
    api = launch('api', release.serverEntry, { HOST: '127.0.0.1', PORT: String(apiPort), RUNTIME_HOST: '127.0.0.1', RUNTIME_PORT: String(apiPort),
      APP_PROJECT_ROOT: root, PUBLIC_TEST_RELEASE: release.id, PUBLIC_WEB_ORIGIN_FILE: join(runtime, 'public-web-origin.json'),
      BUYIN_RUNTIME_ROOT: release.files?.some(file => file.path === 'scripts/buyin-single-product-collector.py') ? release.directory : root,
      SPEECH_GATEWAY_REVISION:existsSync(join(root,'services/speech-gateway/gateway.py'))?createHash('sha256').update(readFileSync(join(root,'services/speech-gateway/gateway.py'))).digest('hex'):'',
      ENABLE_WORKERS: String(state.workers),
      TASK_FAILURE_LOG_DIR: join(root, 'logs/task-failures') });
    web = launch('web', release.webServerEntry ?? join(root, 'scripts/serve-public-web.mjs'), {
      PUBLIC_WEB_PORT: String(webPort), PUBLIC_API_TARGET: 'http://127.0.0.1:' + apiPort, PUBLIC_WEB_DIST: release.webDist,
      PUBLIC_WEB_PREVIOUS_DIST: release.previousWebDist ?? '' });
    state.apiPid = api.pid; state.webPid = web.pid; save();
    await waitForHealth();
    state.phase = 'ready'; save();
    let checking=false;
    const check=async()=>{
      if(stopping||checking)return;checking=true;
      try{
        let origin;try{origin=JSON.parse(readFileSync(join(runtime,'public-web-origin.json'),'utf8')).origin;}catch{}
        const disk=statfsSync(root),freeBytes=disk.bavail*disk.bsize;
        const health=await inspectServiceHealth({origin,release:release.id,freeBytes,requireReady:state.workers});
        const issues=[...new Set([...health.issues,...runtimeIssues])];
        state.health={...health,status:issues.length?'attention':'healthy',issues,freeBytes,checkedAt:new Date().toISOString()};save();
      }catch{state.health={status:'attention',issues:['HEALTH_MONITOR_FAILED'],checkedAt:new Date().toISOString()};save();}
      finally{checking=false;}
    };
    monitor=setInterval(()=>void check(),30000);void check();
  } catch (error) {
    if(shutdownPromise){await shutdownPromise;return;}
    stopping=true;clearInterval(monitor);
    state.phase = 'failed'; state.error = error.message; save();
    await owned.stop(web); await owned.stop(api); releaseWorkers();control.close(); control.closeIdleConnections(); throw error;
  }
}

async function main() {
  const action = args[0] ?? 'status';
  if (action === '--supervise') return supervise();
  if (!['start', 'status', 'stop'].includes(action)) throw Error('Use start, status or stop');
  const old = readState();
  if (action !== 'start') { if (!old) throw Error('SERVICE_NOT_REGISTERED'); console.log(JSON.stringify(await request(old, action), null, 2)); return; }
  if (old) {
    let current; try { current = await request(old, 'status'); } catch { /* stale state is not a live service */ }
    if (current && current.phase !== 'stopped') throw Error('SERVICE_ALREADY_RUNNING: stop it before switching releases');
  }
  await readRelease();
  mkdirSync(runtime, { recursive: true });
  rotateClosedLog(join(runtime, 'production-supervisor-' + controlPort + '.out.log'));
  rotateClosedLog(join(runtime, 'production-supervisor-' + controlPort + '.err.log'));
  const out = openSync(join(runtime, 'production-supervisor-' + controlPort + '.out.log'), 'a');
  const err = openSync(join(runtime, 'production-supervisor-' + controlPort + '.err.log'), 'a');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--supervise', ...args.slice(1)],
    { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', out, err] });
  closeSync(out); closeSync(err); child.unref();
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const next = readState();
    if (next?.managerPid === child.pid) {
      if (next.phase === 'failed') throw Error(next.error);
      if (next.phase === 'ready') { console.log(JSON.stringify(visible(next), null, 2)); return; }
    }
    await pause(500);
  }
  throw Error('STARTUP_TIMEOUT: inspect the private supervisor logs');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
