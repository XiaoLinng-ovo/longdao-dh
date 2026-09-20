import { loadRootEnv } from './infrastructure/load-env.js';
import { buildApp } from './app.js';

loadRootEnv();

const app = buildApp();
const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? '0.0.0.0';

if (process.env.ENABLE_WORKERS === 'true') {
  const { registerWorkers } = await import('./workers/register.js');
  registerWorkers();
}

try {
  await app.listen({ port, host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
