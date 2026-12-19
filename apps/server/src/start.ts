import { buildApp } from './app.js';
import { ensureLocalObjectStorage } from './infrastructure/local-storage.js';
import { closeDatabase } from './infrastructure/postgres.js';
import { closeRedis } from './infrastructure/redis.js';
import { closeQueues } from './infrastructure/jobs/queues.js';
import { startTaskFailureLogging } from './infrastructure/task-failure-logs.js';
import { startPlatformMonitoring } from './modules/platform-monitor-runtime.js';
import { recordMonitor, flushMonitor } from './infrastructure/platform-monitor.js';
import { createGracefulShutdown } from './infrastructure/graceful-shutdown.js';
import { assertClosureRecoveryReady } from './infrastructure/account-closure-access.js';


// A restored database must reconcile with the independent ledger before ANY worker or listener starts.
try { await assertClosureRecoveryReady(); }
catch { console.error('ACCOUNT_CLOSURE_RECOVERY_REQUIRED: startup blocked before workers/listener.'); process.exit(1); }

const app = buildApp();
const port = Number(process.env.RUNTIME_PORT ?? 4000);
const host = process.env.RUNTIME_HOST ?? '0.0.0.0';
const stopTaskFailureLogging = startTaskFailureLogging();
let stopPlatformMonitoring: (()=>Promise<void>) | undefined;
let lifecycleWork:Promise<unknown>|undefined;
let lifecycleTimer:NodeJS.Timeout|undefined;
if(process.env.DATABASE_URL && process.env.ACCOUNT_LIFECYCLE_WORKER_ENABLED!=='false') {
  const {sweepAccountLifecycle}=await import('./workers/account-lifecycle.js');
  const sweep=()=>{
    if(lifecycleWork)return;
    lifecycleWork=sweepAccountLifecycle().catch(error=>app.log.error(error,'Account lifecycle sweep failed')).finally(()=>{lifecycleWork=undefined;});
  };
  lifecycleTimer=setInterval(sweep,15000);lifecycleTimer.unref();
}
let closeWorkers: (() => Promise<void>) | undefined;
if (process.env.ENABLE_WORKERS === 'true') {
  const { registerWorkers, stopWorkers, getRegisteredWorkers } = await import('./workers/register.js');
  registerWorkers();
  closeWorkers = async () => {
    await Promise.all([stopWorkers(), ...getRegisteredWorkers().map(worker => worker.close())]);
  };
}

let stopVideoDownloads: (() => void | Promise<void>) | undefined;
let stopBuyinArchive: (() => Promise<void>) | undefined;
let workerDrain: Promise<unknown> | undefined;
function drainWorkers() {
  return workerDrain ??= Promise.all([stopVideoDownloads?.(), stopBuyinArchive?.(), closeWorkers?.()]);
}
app.addHook('onClose', async () => {
  if(lifecycleTimer)clearInterval(lifecycleTimer);
  await lifecycleWork;
  await drainWorkers();
  await stopPlatformMonitoring?.();
  await closeQueues();
  await closeRedis();
  await stopTaskFailureLogging();
  await closeDatabase();
});

// Keep HTTP available while long-running jobs finish; do not close it first.
const finishShutdown = createGracefulShutdown(drainWorkers, () => app.close());
async function shutdown() {
  try {
    await finishShutdown();
    process.exit(0);
  }
  catch (error) { app.log.error(error, 'Graceful shutdown failed'); process.exit(1); }
}
process.on('message', message => {
  if (message && typeof message === 'object' && 'type' in message && message.type === 'public-test:shutdown') void shutdown();
});
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

try {
  if (process.env.DATABASE_URL && process.env.ENABLE_WORKERS !== 'true'
      && process.env.BUYIN_COLLECTOR_ENABLED?.trim().toLowerCase() === 'true') {
    // Manual collection runs in the API even when the scheduler is disabled.
    const { recoverInterruptedBuyinCollectionRuns } = await import('./modules/buyin-collection.js');
    const { recovered } = await recoverInterruptedBuyinCollectionRuns();
    if (recovered > 0) app.log.warn({ recovered }, 'Paused interrupted Buyin collection runs');
  }
  await ensureLocalObjectStorage();
  await app.listen({ port, host });
  stopPlatformMonitoring=startPlatformMonitoring();
  if (process.env.DATABASE_URL && process.env.ENABLE_VIDEO_DOWNLOADS !== 'false') {
    const { startVideoDownloadWorker } = await import('./workers/video-downloads.js');
    app.log.info('Starting video download worker');
    stopVideoDownloads = startVideoDownloadWorker(error => app.log.error(error, 'Video download worker failed'));
    const { startBuyinArchiveWorker } = await import('./workers/buyin-video-archive.js');
    stopBuyinArchive = startBuyinArchiveWorker(error => app.log.error(error, 'Buyin video archive worker failed'));
    app.log.info('Video download worker started');
  } else {
    app.log.warn('Video download worker disabled: DATABASE_URL is missing or ENABLE_VIDEO_DOWNLOADS=false');
  }
} catch (error) {
  app.log.error(error, 'Server startup failed');
  recordMonitor({category:'alert',module:'api',stage:'startup',code:'API_STARTUP_FAILED',severity:'error'});
  await Promise.race([flushMonitor(),new Promise(resolve=>setTimeout(resolve,1500))]);
  process.exit(1);
}
