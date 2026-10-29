import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { QueueEvents } from 'bullmq';
import { closeDatabase, getPool } from '../apps/server/src/infrastructure/postgres.ts';
import { closeRedis, getRedisClient } from '../apps/server/src/infrastructure/redis.ts';
import { closeQueues, getQueue } from '../apps/server/src/infrastructure/jobs/queues.ts';
import { publishOutboxEvent, sweepOutboxEvents } from '../apps/server/src/infrastructure/jobs/outbox.ts';
import type { OutboxEvent } from '../apps/server/src/infrastructure/outbox/index.ts';

test('outbox publish and sweep use stable BullMQ-compatible job IDs', {
  skip: !process.env.REDIS_URL || !process.env.DATABASE_URL,
  timeout: 20_000,
}, async () => {
  const queue = getQueue('outbox-dispatch');
  const pool = getPool();
  assert.ok(queue);
  assert.ok(pool);
  const eventClient = getRedisClient().duplicate();
  const events = new QueueEvents('outbox-dispatch', { connection: eventClient });
  const makeEvent = (): OutboxEvent => ({
    id: randomUUID(),
    workspaceId: randomUUID(),
    topic: 'setup-regression',
    eventType: 'queue-validation',
    payload: {},
    status: 'pending',
    attempts: 0,
    createdAt: new Date().toISOString(),
  });
  const direct = makeEvent();
  const swept = makeEvent();
  const originalQuery = pool.query;
  try {
    await events.waitUntilReady();
    assert.equal(await publishOutboxEvent(direct), true);
    assert.equal(await publishOutboxEvent(direct), true);
    // Isolate sweep selection from real business events; Redis still validates the ID.
    (pool as any).query = async () => ({ rows: [swept] });
    assert.deepEqual(await sweepOutboxEvents(), { scanned: 1, queued: 1 });
    pool.query = originalQuery;

    for (const event of [direct, swept]) {
      const job = await queue.getJob(`outbox-${event.id}`);
      assert.ok(job);
      assert.equal(job.id, `outbox-${event.id}`);
      assert.equal(job.id.includes(':'), false);
      // Synthetic IDs never reference real business rows. A running backend
      // confirms consumption without inserting or changing database records.
      const result = await job.waitUntilFinished(events, 10_000);
      assert.equal(result.action, 'not_found');
    }
  } finally {
    pool.query = originalQuery;
    for (const event of [direct, swept]) {
      const job = await queue.getJob(`outbox-${event.id}`);
      if (job && await job.getState() !== 'active') await job.remove();
    }
    await events.close();
    eventClient.disconnect();
    await closeQueues();
    await closeRedis();
    await closeDatabase();
  }
});
