import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { getPool } from '../apps/server/src/infrastructure/postgres.ts';
import {
  getOutboxEvent,
  insertOutboxEvent,
  markOutboxEventFailed,
  markOutboxEventPublishedById,
} from '../apps/server/src/infrastructure/outbox/index.ts';
import {
  outboxEventTypes,
  outboxIdempotencyKey,
  outboxTopics,
} from '../apps/server/src/infrastructure/outbox/events.ts';

const workspaceId = '20000000-0000-0000-0000-000000000001';
const otherWorkspaceId = '20000000-0000-0000-0000-000000000002';

test('outboxIdempotencyKey 会过滤空值和纯空白片段', () => {
  assert.equal(
    outboxIdempotencyKey('scope', null, undefined, '', '   ', 'a', 0, 'b'),
    'scope:a:0:b',
  );
  assert.equal(outboxIdempotencyKey('scope', null, undefined, '', '   '), 'scope');
});

test(
  'Outbox 基础设施：真实 PostgreSQL 事务回归',
  { skip: !process.env.DATABASE_URL },
  async () => {
    const pool = getPool();
    assert.ok(pool, '需要 DATABASE_URL 才能运行 Outbox 真实数据库测试');

    const client = await pool.connect();
    const originalPoolQuery = pool.query;
    const testRunId = randomUUID();

    // markOutboxEventFailed / markOutboxEventPublishedById 当前通过全局连接池执行。
    // 测试内把 Pool.query 临时转发到同一个事务连接，确保这些函数能看到未提交数据；
    // finally 中会恢复原始方法，避免影响其他测试。
    (pool as any).query = (text: string, values?: unknown[]) => client.query(text, values);

    try {
      await client.query('BEGIN');

      // 1. 基础插入：直接回归此前的 RETURNING / 悬空逗号 SQL 语法问题。
      const inserted = await insertOutboxEvent(client, {
        workspaceId,
        topic: outboxTopics.generationTasks,
        eventType: outboxEventTypes.generationStarted,
        payload: { taskId: `insert-${testRunId}` },
        idempotencyKey: `outbox-test-insert-${testRunId}`,
      });
      assert.ok(inserted.id, '插入后应返回事件 id');
      assert.equal(inserted.status, 'pending');
      assert.equal(inserted.attempts, 0);
      assert.equal(inserted.workspaceId, workspaceId);
      assert.equal(inserted.topic, outboxTopics.generationTasks);
      assert.equal(inserted.eventType, outboxEventTypes.generationStarted);

      // 2. 相同 (workspaceId, topic, idempotencyKey) 二次插入应命中 ON CONFLICT，
      //    复用同一个 id，并把此前执行状态真正重置为 pending / attempts=0。
      await client.query(
        `UPDATE outbox_events
            SET status = 'published',
                attempts = 3,
                last_error = '旧错误',
                published_at = now()
          WHERE id = $1 AND workspace_id = $2`,
        [inserted.id, workspaceId],
      );

      const upserted = await insertOutboxEvent(client, {
        workspaceId,
        topic: outboxTopics.generationTasks,
        eventType: outboxEventTypes.generationSucceeded,
        payload: { taskId: `upsert-${testRunId}` },
        availableAt: new Date(Date.now() + 60_000),
        idempotencyKey: `outbox-test-insert-${testRunId}`,
      });
      assert.equal(upserted.id, inserted.id, '相同幂等键应返回同一个 id');
      assert.equal(upserted.status, 'pending');
      assert.equal(upserted.attempts, 0);
      assert.equal(upserted.lastError, null);
      assert.equal(upserted.publishedAt, null);
      assert.equal(upserted.eventType, outboxEventTypes.generationSucceeded);
      assert.deepEqual(upserted.payload, { taskId: `upsert-${testRunId}` });

      // 3. 普通失败：标记 failed，并写入 last_error。
      const failureEvent = await insertOutboxEvent(client, {
        workspaceId,
        topic: outboxTopics.contentFission,
        eventType: outboxEventTypes.contentFissionGenerated,
        payload: { runId: testRunId },
        idempotencyKey: `outbox-test-failed-${testRunId}`,
      });
      await markOutboxEventFailed(failureEvent.id, workspaceId, '下游暂时不可用', {
        maxAttempts: 3,
        backoffMs: 5_000,
      });
      const failed = await getOutboxEvent(failureEvent.id, workspaceId);
      assert.ok(failed, '应能读回失败事件');
      assert.equal(failed.status, 'failed');
      assert.equal(failed.lastError, '下游暂时不可用');

      // 4. 最大尝试次数：模拟已被 claim 消费一次后 attempts=1；
      //    maxAttempts=1 时应进入 dead，不再自动重试。
      const deadEvent = await insertOutboxEvent(client, {
        workspaceId,
        topic: outboxTopics.platformConnections,
        eventType: outboxEventTypes.platformSyncCompleted,
        payload: { connectionId: testRunId },
        idempotencyKey: `outbox-test-dead-${testRunId}`,
      });
      await client.query(
        `UPDATE outbox_events SET attempts = 1 WHERE id = $1 AND workspace_id = $2`,
        [deadEvent.id, workspaceId],
      );
      await markOutboxEventFailed(deadEvent.id, workspaceId, '连续失败', {
        maxAttempts: 1,
        backoffMs: 1_000,
      });
      const dead = await getOutboxEvent(deadEvent.id, workspaceId);
      assert.ok(dead, '应能读回 dead 事件');
      assert.equal(dead.status, 'dead');
      assert.equal(dead.attempts, 1);
      assert.equal(dead.lastError, '连续失败');

      // 5. 发布成功：写入 published 状态及 published_at。
      const publishEvent = await insertOutboxEvent(client, {
        workspaceId,
        topic: outboxTopics.campaigns,
        eventType: outboxEventTypes.campaignLaunched,
        payload: { campaignId: testRunId },
        idempotencyKey: `outbox-test-published-${testRunId}`,
      });
      await markOutboxEventPublishedById(publishEvent.id, workspaceId);
      const published = await getOutboxEvent(publishEvent.id, workspaceId);
      assert.ok(published, '应能读回已发布事件');
      assert.equal(published.status, 'published');
      assert.ok(published.publishedAt, 'published_at 应写入时间');
      assert.equal(published.lastError, null);

      // 6. 租户隔离：同一个 id 在另一个 workspace 下不可见。
      const isolated = await getOutboxEvent(publishEvent.id, otherWorkspaceId);
      assert.equal(isolated, undefined, '不同 workspace 不应读到事件');
      assert.ok(
        await getOutboxEvent(publishEvent.id, workspaceId),
        '原 workspace 仍应读到事件',
      );

      // 所有验证都在事务内完成，最终整体回滚，不污染本地数据。
      await client.query('ROLLBACK');
      console.log('Outbox 基础设施真实数据库回归测试：全部通过（事务已回滚）');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      (pool as any).query = originalPoolQuery;
      client.release();
    }
  },
);
