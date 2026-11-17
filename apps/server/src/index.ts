import { loadRootEnv } from './infrastructure/load-env.js';
import { buildApp } from './app.js';
import { ensureLocalObjectStorage } from './infrastructure/local-storage.js';
import { closeDatabase } from './infrastructure/postgres.js';
import { closeRedis } from './infrastructure/redis.js';
import { closeQueues } from './infrastructure/jobs/queues.js';
import { startTaskFailureLogging } from './infrastructure/task-failure-logs.js';

loadRootEnv();

const app = buildApp();
const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? '0.0.0.0';
const stopTaskFailureLogging = startTaskFailureLogging();

let closeWorkers: (() => Promise<void>) | undefined;
if (process.env.ENABLE_WORKERS === 'true') {
  const { registerWorkers, stopWorkers, getRegisteredWorkers } = await import('./workers/register.js');
  registerWorkers();
  closeWorkers = async () => {
    await Promise.all([stopWorkers(), ...getRegisteredWorkers().map(worker => worker.close())]);
  };
}

let stopVideoDownloads: (() => void | Promise<void>) | undefined;
app.addHook('onClose', async () => {
  await Promise.all([stopVideoDownloads?.(), closeWorkers?.()]);
  await closeQueues();
  await closeRedis();
  await stopTaskFailureLogging();
  await closeDatabase();
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try { await app.close(); process.exit(0); }
  catch (error) { app.log.error(error, 'Graceful shutdown failed'); process.exit(1); }
}
process.on('message', message => {
  if (message && typeof message === 'object' && 'type' in message && message.type === 'public-test:shutdown') void shutdown();
});
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

try {
  await ensureLocalObjectStorage();
  await app.listen({ port, host });
  if (process.env.DATABASE_URL && process.env.ENABLE_VIDEO_DOWNLOADS !== 'false') {
    const { startVideoDownloadWorker } = await import('./workers/video-downloads.js');
    app.log.info('Starting video download worker');
    stopVideoDownloads = startVideoDownloadWorker(error => app.log.error(error, 'Video download worker failed'));
    app.log.info('Video download worker started');
  } else {
    app.log.warn('Video download worker disabled: DATABASE_URL is missing or ENABLE_VIDEO_DOWNLOADS=false');
  }
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
