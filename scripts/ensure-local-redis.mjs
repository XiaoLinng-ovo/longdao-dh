import { existsSync, mkdirSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { loadLocalEnv } from './load-local-env.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
await loadLocalEnv(root);
const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379/0';
const target = new URL(redisUrl);
if (target.protocol !== 'redis:' || target.hostname !== '127.0.0.1' ||
    (target.port && target.port !== '6379') || target.username || target.password) {
  throw new Error('This launcher only manages local Redis at 127.0.0.1:6379 without authentication.');
}

async function respondsToPing() {
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 1000,
    commandTimeout: 1000,
    retryStrategy: () => null,
    maxRetriesPerRequest: 0,
  });
  client.on('error', () => {});
  try {
    await client.connect();
    return await client.ping() === 'PONG';
  } catch {
    return false;
  } finally {
    client.disconnect();
  }
}

if (await respondsToPing()) {
  console.log('Local Redis is already ready at 127.0.0.1:6379.');
} else {
  const cwd = join(root, '.local', 'redis');
  const binary = join(cwd, 'bin', 'Redis-7.4.9-Windows-x64-msys2', 'redis-server.exe');
  if (!existsSync(binary)) {
    throw new Error('Portable Redis is not installed. See docs/local-redis-quickstart.md.');
  }
  mkdirSync(join(cwd, 'data'), { recursive: true });
  const runtime = join(root, '.local', 'runtime');
  mkdirSync(runtime, { recursive: true });
  const stdout = join(runtime, 'redis.stdout.log');
  const stderr = join(runtime, 'redis.stderr.log');
  const out = openSync(stdout, 'a');
  const err = openSync(stderr, 'a');
  let child;
  try {
    // The Windows port resolves absolute paths through its /cygdrive mount.
    const windowsConfig = join(root, 'scripts', 'local-redis.conf').replaceAll('\\', '/');
    const config = windowsConfig.replace(/^([A-Za-z]):/, (_, drive) => `/cygdrive/${drive.toLowerCase()}`);
    child = spawn(binary, [config], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', out, err],
    });
    await once(child, 'spawn');
    child.unref();
  } finally {
    closeSync(out);
    closeSync(err);
  }
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await respondsToPing()) {
      ready = true;
      break;
    }
    if (child.exitCode !== null) break;
    await setTimeout(250);
  }
  if (!ready) {
    throw new Error(`Redis did not become ready. Check ${stdout} and ${stderr}.`);
  }
  writeFileSync(join(runtime, 'redis.json'), JSON.stringify({
    updatedAt: new Date().toISOString(),
    pid: child.pid,
    version: '7.4.9',
    host: '127.0.0.1',
    port: 6379,
    stdout,
    stderr,
  }, null, 2));
  console.log('Local Redis started at 127.0.0.1:6379 with AOF persistence.');
}
