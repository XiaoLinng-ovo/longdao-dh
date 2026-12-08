import { loadRootEnv } from './infrastructure/load-env.js';

try {
  await loadRootEnv();
  // A launcher may disable background jobs, never enable them against database policy.
  if (process.argv.includes('--disable-workers')) {
    process.env.ENABLE_WORKERS = 'false';
    process.env.ENABLE_VIDEO_DOWNLOADS = 'false';
  }
  if (process.argv.includes('--disable-video-downloads')) process.env.ENABLE_VIDEO_DOWNLOADS = 'false';
  await import('./start.js');
} catch {
  console.error('SERVER_BOOTSTRAP_FAILED: check PostgreSQL configuration and the protected bootstrap file');
  process.exitCode = 1;
}
