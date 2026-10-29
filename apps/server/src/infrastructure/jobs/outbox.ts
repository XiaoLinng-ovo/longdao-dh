import { withTransaction } from '../postgres.js';
import {
  insertOutboxEvent,
  type OutboxEvent,
  type OutboxEventInput,
} from '../outbox/index.js';
import { getQueue } from './queues.js';
import { isRedisConfigured } from '../redis.js';

/**
 * 只负责把已经落库的 Outbox 事件投递到 BullMQ。
 * 必须在业务事务提交后调用；投递失败不回滚业务数据，
 * 事件仍可由 replay / 补偿扫描重新投递。
 */
export async function publishOutboxEvent(event: OutboxEvent): Promise<boolean> {
  if (!isRedisConfigured()) return false;
  try {
    const queue = getQueue('outbox-dispatch');
    if (!queue) return false;
    await queue.add(
      'dispatch-outbox-event',
      {
        eventId: event.id,
        workspaceId: event.workspaceId,
        topic: event.topic,
        eventType: event.eventType,
        payload: event.payload ?? {},
      },
      { jobId: `outbox-${event.id}` },
    );
    return true;
  } catch (error) {
    console.error('[outbox] failed to publish event', event.id, error);
    return false;
  }
}

/**
 * 兼容旧调用：自行开启事务插入事件后立即投递。
 * 核心链路应优先使用“withTransaction 内 insertOutboxEvent + 事务后 publishOutboxEvent”。
 */
export async function enqueueOutboxEvent(input: OutboxEventInput): Promise<OutboxEvent> {
  const event = await withTransaction(async (client) => insertOutboxEvent(client, input));
  await publishOutboxEvent(event);
  return event;
}

/**
 * 补偿扫描：把 pending/failed 且已到重试时间的事件重新投递到队列。
 * Redis 抖动或进程重启时，业务事件不会丢；由 Worker 注册的定时器周期调用。
 */
export async function sweepOutboxEvents(limit = 200): Promise<{ scanned: number; queued: number }> {
  if (!isRedisConfigured()) return { scanned: 0, queued: 0 };
  const { query } = await import('../postgres.js');
  const result = await query<{ id: string; workspaceId: string; topic: string; eventType: string; payload: unknown }>(
    `SELECT id, workspace_id AS "workspaceId", topic, event_type AS "eventType", payload
       FROM outbox_events
      WHERE status IN ('pending','failed')
        AND available_at <= now()
      ORDER BY available_at, id
      LIMIT $1`,
    [limit],
  );
  const rows = result?.rows ?? [];
  if (rows.length === 0) return { scanned: 0, queued: 0 };

  const queue = getQueue('outbox-dispatch');
  if (!queue) return { scanned: rows.length, queued: 0 };

  let queued = 0;
  for (const row of rows) {
    try {
      await queue.add(
        'dispatch-outbox-event',
        {
          eventId: row.id,
          workspaceId: row.workspaceId,
          topic: row.topic,
          eventType: row.eventType,
          payload: row.payload ?? {},
        },
        { jobId: `outbox-${row.id}` },
      );
      queued += 1;
    } catch {
      // 保持 failed 状态等待下一轮扫描
    }
  }
  return { scanned: rows.length, queued };
}
