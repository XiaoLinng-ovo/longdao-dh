import type { PoolClient } from 'pg';
import { query } from '../postgres.js';

export type OutboxEventInput = {
  workspaceId: string;
  topic: string;
  eventType: string;
  payload?: Record<string, unknown>;
  availableAt?: Date;
  dispatchKey?: string;
  idempotencyKey?: string;
};

export type OutboxEvent = OutboxEventInput & {
  id: string;
  status: 'pending' | 'published' | 'failed' | 'dead';
  attempts: number;
  lastError?: string | null;
  createdAt: string;
  publishedAt?: string | null;
};

export async function insertOutboxEvent(client: PoolClient, input: OutboxEventInput): Promise<OutboxEvent> {
  const result = await client.query<OutboxEvent>(
    `INSERT INTO outbox_events
      (workspace_id, topic, event_type, payload, available_at, dispatch_key, idempotency_key)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
     ON CONFLICT (workspace_id, topic, idempotency_key)
     DO UPDATE SET payload = EXCLUDED.payload,
                   event_type = EXCLUDED.event_type,
                   dispatch_key = EXCLUDED.dispatch_key,
                   status = 'pending',
                   attempts = 0,
                   last_error = NULL,
                   available_at = EXCLUDED.available_at,
                   published_at = NULL
     RETURNING id, workspace_id AS "workspaceId", topic, event_type AS "eventType", payload,
               status, attempts, available_at AS "availableAt", last_error AS "lastError",
               dispatch_key AS "dispatchKey", idempotency_key AS "idempotencyKey",
               created_at AS "createdAt", published_at AS "publishedAt"`,
    [
      input.workspaceId,
      input.topic,
      input.eventType,
      JSON.stringify(input.payload ?? {}),
      input.availableAt ?? new Date(),
      input.dispatchKey ?? null,
      input.idempotencyKey ?? null,
    ],
  );
  return result.rows[0];
}

export async function claimPendingOutboxEvents(input: {
  workspaceId: string;
  topic?: string;
  limit?: number;
}): Promise<OutboxEvent[]> {
  const result = await query<OutboxEvent>(
    `UPDATE outbox_events
        SET status = 'failed',
            attempts = attempts + 1,
            last_error = COALESCE(last_error, $4)
      WHERE id IN (
        SELECT id
          FROM outbox_events
         WHERE workspace_id = $1
           AND ($2::text IS NULL OR topic = $2)
           AND status = 'pending'
           AND available_at <= now()
         ORDER BY available_at, id
         LIMIT $3
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id, workspace_id AS "workspaceId", topic, event_type AS "eventType", payload,
                status, attempts, available_at AS "availableAt", last_error AS "lastError",
                dispatch_key AS "dispatchKey", idempotency_key AS "idempotencyKey",
                created_at AS "createdAt", published_at AS "publishedAt"`,
    [input.workspaceId, input.topic ?? null, input.limit ?? 10, 'claimed'],
  );
  return result?.rows ?? [];
}

export async function markOutboxEventPublished(client: PoolClient, id: string, workspaceId: string): Promise<void> {
  await client.query(
    `UPDATE outbox_events
        SET status = 'published', published_at = now(), last_error = NULL
      WHERE id = $1 AND workspace_id = $2`,
    [id, workspaceId],
  );
}
/** 读取单个事件（派发 Worker 使用），不做状态变更。 */
export async function getOutboxEvent(id: string, workspaceId: string): Promise<OutboxEvent | undefined> {
  const result = await query<OutboxEvent>(
    `SELECT id, workspace_id AS "workspaceId", topic, event_type AS "eventType", payload,
             status, attempts, available_at AS "availableAt", last_error AS "lastError",
             dispatch_key AS "dispatchKey", idempotency_key AS "idempotencyKey",
             created_at AS "createdAt", published_at AS "publishedAt"
        FROM outbox_events
       WHERE id = $1 AND workspace_id = $2`,
    [id, workspaceId],
  );
  return result?.rows[0];
}

/** 派发失败：累加尝试次数，超过上限标记 dead，否则按退避时间重试。 */
export async function markOutboxEventFailed(
  id: string,
  workspaceId: string,
  error: string,
  options: { maxAttempts?: number; backoffMs?: number } = {},
): Promise<void> {
  const maxAttempts = options.maxAttempts ?? 5;
  const backoffMs = options.backoffMs ?? 30_000;
  await query(
    `UPDATE outbox_events
        SET status = CASE WHEN attempts >= $3 THEN 'dead' ELSE 'failed' END,
            last_error = $4,
            available_at = now() + ($5::int * interval '1 millisecond')
      WHERE id = $1 AND workspace_id = $2 AND status <> 'published'`,
    [id, workspaceId, maxAttempts, error.slice(0, 2000), backoffMs],
  );
}

/** 供派发 Worker 直接消费时标记 published（按 id 精确更新）。 */
export async function markOutboxEventPublishedById(id: string, workspaceId: string): Promise<void> {
  await query(
    `UPDATE outbox_events
        SET status = 'published', published_at = now(), last_error = NULL
      WHERE id = $1 AND workspace_id = $2`,
    [id, workspaceId],
  );
}
