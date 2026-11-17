import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { closeDatabase, getPool } from '../apps/server/src/infrastructure/postgres.ts';
import { sweepTimedOutGenerationTasks } from '../apps/server/src/modules/generation-timeout.ts';

const workspaceId = '20000000-0000-0000-0000-000000000001';

after(closeDatabase);

async function withRollback<T>(fn: (client: any) => Promise<T>): Promise<T> {
  const pool = getPool();
  assert.ok(pool, '需要 DATABASE_URL');
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

test(
  '生成任务超时扫描：修复旧版原创分析任务的超时和重试策略',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withRollback(async (client) => {
      const key = `timeout-retry-${randomUUID()}`;
      const inserted = await client.query(
        `INSERT INTO generation_tasks
           (workspace_id, task_type, status, idempotency_key, started_at, timeout_seconds, max_retries, retry_count, parameters, provider, model, prompt_version)
         VALUES ($1, 'frame-analysis', 'running', $2, now() - interval '2 hours', 43200, 0, 0, '{"renderMode":"ai-original"}'::jsonb, 'openai-compatible', 'retry-model', 'retry-prompt')
         RETURNING id`,
        [workspaceId, key],
      );
      const taskId = inserted.rows[0].id;

      // 扫描器使用 withTransaction（独立连接），因此这里需要先提交才能被扫到。
      await client.query('COMMIT');

      try {
        const outcome = await sweepTimedOutGenerationTasks(50);
        assert.ok(outcome.result.scanned >= 1, '应扫到至少一个超时任务');

        const check = await client.query(
          `SELECT status, retry_count AS "retryCount", error_code AS "errorCode", last_timeout_at AS "lastTimeoutAt", started_at AS "startedAt"
             FROM generation_tasks WHERE id = $1`,
          [taskId],
        );
        const row = check.rows[0];
        assert.equal(row.status, 'queued', '未达上限应回到 queued 等待重试');
        assert.equal(row.retryCount, 1, 'retry_count 应累加');
        assert.equal(row.startedAt, null, '重新排队后应清空本次运行开始时间');
        assert.ok(row.lastTimeoutAt, '应记录超时时间');

        const events = await client.query(
          `SELECT action, actor_type AS "actorType", from_status AS "fromStatus", to_status AS "toStatus"
             FROM generation_task_events WHERE task_id = $1`,
          [taskId],
        );
        assert.equal(events.rows.length, 1);
        assert.equal(events.rows[0].action, 'retried');
        assert.equal(events.rows[0].actorType, 'system');

        const outbox = await client.query(
          `SELECT event_type AS "eventType", status FROM outbox_events
            WHERE workspace_id = $1 AND idempotency_key LIKE $2`,
          [workspaceId, `generation.timeout:${taskId}:%`],
        );
        assert.equal(outbox.rows.length, 1, '超时应写入 Outbox 事件');
        assert.equal(outbox.rows[0].eventType, 'generation.started');

        const queued = outcome.requeue.find((item: { id: string }) => item.id === taskId);
        assert.ok(queued, '超时任务应出现在待重新入队列表');
        assert.equal(queued.retryCount, 1);
        assert.equal(queued.provider, 'openai-compatible');
        assert.equal(queued.model, 'retry-model');
        assert.equal(queued.promptVersion, 'retry-prompt');
      } finally {
        await client.query('BEGIN');
        await client.query('DELETE FROM outbox_events WHERE workspace_id = $1 AND idempotency_key LIKE $2', [workspaceId, `generation.timeout:${taskId}:%`]);
        await client.query('DELETE FROM generation_task_events WHERE task_id = $1', [taskId]);
        await client.query('DELETE FROM generation_tasks WHERE id = $1', [taskId]);
        await client.query('COMMIT');
      }
    });
  },
);

test(
  '生成任务超时扫描：达到重试上限时标记 failed',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withRollback(async (client) => {
      const key = `timeout-fail-${randomUUID()}`;
      const inserted = await client.query(
        `INSERT INTO generation_tasks
           (workspace_id, task_type, status, idempotency_key, started_at, timeout_seconds, max_retries, retry_count)
         VALUES ($1, 'batch-fission', 'running', $2, now() - interval '2 hours', 60, 2, 2)
         RETURNING id`,
        [workspaceId, key],
      );
      const taskId = inserted.rows[0].id;
      await client.query('COMMIT');

      try {
        await sweepTimedOutGenerationTasks(50);

        const check = await client.query(
          `SELECT status, retry_count AS "retryCount", error_code AS "errorCode"
             FROM generation_tasks WHERE id = $1`,
          [taskId],
        );
        const row = check.rows[0];
        assert.equal(row.status, 'failed', '达到上限应标记 failed');
        assert.equal(row.retryCount, 2, 'failed 不应再累加重试次数');
        assert.equal(row.errorCode, 'GENERATION_TIMEOUT');

        const events = await client.query(
          `SELECT action, actor_type AS "actorType" FROM generation_task_events WHERE task_id = $1`,
          [taskId],
        );
        assert.equal(events.rows[0].action, 'timed_out');
        assert.equal(events.rows[0].actorType, 'system');

        const outbox = await client.query(
          `SELECT event_type AS "eventType" FROM outbox_events
            WHERE workspace_id = $1 AND idempotency_key LIKE $2`,
          [workspaceId, `generation.timeout:${taskId}:%`],
        );
        assert.equal(outbox.rows[0]?.eventType, 'generation.failed');
      } finally {
        await client.query('BEGIN');
        await client.query('DELETE FROM outbox_events WHERE workspace_id = $1 AND idempotency_key LIKE $2', [workspaceId, `generation.timeout:${taskId}:%`]);
        await client.query('DELETE FROM generation_task_events WHERE task_id = $1', [taskId]);
        await client.query('DELETE FROM generation_tasks WHERE id = $1', [taskId]);
        await client.query('COMMIT');
      }
    });
  },
);

test(
  '生成任务超时扫描：未超时的 running 任务不受影响',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withRollback(async (client) => {
      const key = `timeout-alive-${randomUUID()}`;
      const inserted = await client.query(
        `INSERT INTO generation_tasks
           (workspace_id, task_type, status, idempotency_key, started_at, timeout_seconds)
         VALUES ($1, 'storyboard', 'running', $2, now(), 3600)
         RETURNING id`,
        [workspaceId, key],
      );
      const taskId = inserted.rows[0].id;
      await client.query('COMMIT');

      try {
        await sweepTimedOutGenerationTasks(50);
        const check = await client.query(
          `SELECT status, retry_count AS "retryCount" FROM generation_tasks WHERE id = $1`,
          [taskId],
        );
        assert.equal(check.rows[0].status, 'running', '未超时任务应保持 running');
        assert.equal(check.rows[0].retryCount, 0);
      } finally {
        await client.query('BEGIN');
        await client.query('DELETE FROM generation_tasks WHERE id = $1', [taskId]);
        await client.query('COMMIT');
      }
    });
  },
);
