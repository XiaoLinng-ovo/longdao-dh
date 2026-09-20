import { Queue } from 'bullmq';
import { getRedisClient, isRedisConfigured } from '../redis.js';

export const queueNames = [
  'generation',
  'outbox-dispatch',
  'material-processing',
  'campaign-sync',
  'order-sync',
] as const;

export type QueueName = (typeof queueNames)[number];

const queues = new Map<QueueName, Queue>();

export function getQueue(name: QueueName) {
  if (!isRedisConfigured()) return undefined;
  const existing = queues.get(name);
  if (existing) return existing;
  const queue = new Queue(name, {
    connection: getRedisClient(),
  });
  queue.on('error', (error) => {
    console.error(`[queues] ${name} queue error:`, error);
  });
  queues.set(name, queue);
  return queue;
}

export async function closeQueues() {
  await Promise.all([...queues.values()].map((queue) => queue.close()));
  queues.clear();
}
