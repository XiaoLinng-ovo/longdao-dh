import type { FastifyInstance } from 'fastify';
import { ok } from '../types.js';
import { HttpError, workspaceUser } from '../infrastructure/http.js';
import { isDatabaseConfigured, query } from '../infrastructure/postgres.js';
import { isRedisConfigured } from '../infrastructure/redis.js';
import { getQueue, queueNames } from '../infrastructure/jobs/queues.js';
import type { OutboxEvent } from '../infrastructure/outbox/index.js';

const outboxFields = `id, workspace_id AS "workspaceId", topic, event_type AS "eventType",
  payload, status, attempts, available_at AS "availableAt", last_error AS "lastError",
  dispatch_key AS "dispatchKey", idempotency_key AS "idempotencyKey",
  created_at AS "createdAt", published_at AS "publishedAt"`;

export async function registerSystemRoutes(app: FastifyInstance) {
  app.get('/api/v1/system/queues/status', async (request) => {
    await workspaceUser(request, ['platform_admin']);
    const redisConfigured = isRedisConfigured();
    const workersEnabled = process.env.ENABLE_WORKERS === 'true';

    return ok(request, {
      redis: {
        configured: redisConfigured,
        status: redisConfigured ? 'configured' : 'disabled',
      },
      workers: {
        enabled: workersEnabled,
        status: workersEnabled ? 'enabled' : 'disabled',
      },
      queues: queueNames.map((name) => ({
        name,
        configured: redisConfigured,
      })),
    });
  });

  app.post('/api/v1/system/outbox/replay', async (request) => {
    await workspaceUser(request, ['platform_admin']);

    if (!isRedisConfigured()) throw new HttpError(503, 'QUEUE_UNAVAILABLE');
    if (!isDatabaseConfigured()) throw new HttpError(503, 'DATABASE_NOT_CONFIGURED');

    const result = await query<OutboxEvent>(
      `SELECT ${outboxFields}
         FROM outbox_events
        WHERE status IN ('failed', 'dead')
        ORDER BY available_at, id
        LIMIT 1000`,
    );

    if (!result) throw new HttpError(503, 'DATABASE_UNAVAILABLE');

    const queue = (() => {
      try {
        return getQueue('outbox-dispatch');
      } catch {
        return undefined;
      }
    })();
    if (!queue) throw new HttpError(503, 'QUEUE_UNAVAILABLE');

    let queued = 0;
    const failures: Array<{ id: string; error: string }> = [];

    for (const event of result.rows) {
      try {
        await queue.add(
          'dispatch-outbox-event',
          {
            eventId: event.id,
            workspaceId: event.workspaceId,
            topic: event.topic,
            eventType: event.eventType,
            payload: event.payload ?? {},
          },
          { jobId: event.id },
        );
        queued += 1;
      } catch (error) {
        failures.push({
          id: event.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (queued === 0 && failures.length > 0 && failures.length === result.rows.length) {
      throw new HttpError(503, 'QUEUE_UNAVAILABLE');
    }

    return ok(request, {
      candidates: result.rows.length,
      queued,
      failures,
    });
  });
}