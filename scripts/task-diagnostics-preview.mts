import { buildApp } from '../apps/server/src/app.js';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.js';
import { closeRedis } from '../apps/server/src/infrastructure/redis.js';
import { closeQueues } from '../apps/server/src/infrastructure/jobs/queues.js';

// HTTP-only preview: no generation workers, downloads, or lifecycle sweeps.
const app = buildApp();
app.addHook('onClose', async () => { await closeQueues(); await closeRedis(); await closeDatabase(); });
for (const signal of ['SIGTERM','SIGINT'] as const) process.on(signal, () => { void app.close(); });
await app.listen({host:'127.0.0.1',port:Number(process.env.PORT ?? 4000)});
