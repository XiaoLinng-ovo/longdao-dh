import { Redis } from 'ioredis';

let redis: Redis | undefined;

export function isRedisConfigured() {
  return Boolean(process.env.REDIS_URL);
}

export function getRedisClient() {
  if (!isRedisConfigured()) throw new Error('REDIS_NOT_CONFIGURED');
  redis ??= new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: null,
    lazyConnect: true,
  });
  return redis;
}

export async function closeRedis() {
  await redis?.quit();
  redis = undefined;
}