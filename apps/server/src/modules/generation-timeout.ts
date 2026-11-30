import type { PoolClient } from 'pg';
import { withTransaction } from '../infrastructure/postgres.js';
import { enqueueGenerationTask, recordGenerationEnqueueFailure } from '../infrastructure/jobs/generation.js';
import { isRedisConfigured } from '../infrastructure/redis.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';
import { processGenerationJob } from '../workers/generation.js';
import { canResumeAccountTask, lockAccountLifecycle } from './account-lifecycle.js';

export type TimeoutSweepResult = {
  scanned: number;
  retried: number;
  failed: number;
  requeued: number;
  inlineProcessed: number;
};

type TimeoutRow = {
  id: string;
  workspaceId: string;
  taskType: string;
  retryCount: number;
  maxRetries: number;
  status: string;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  billed: boolean;
  referenceAnalysis: boolean;
  chunkedReference: boolean;
  interrupted: boolean;
};

export type RequeueTarget = {
  id: string;
  workspaceId: string;
  taskType: string;
  retryCount: number;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
};

/**
 * 生成任务超时扫描。
 *
 * 设计约束：generation_tasks 已具备 timeout_seconds / max_retries / retry_count，
 * 但此前没有任何调度者会真正触发超时。这里按 started_at 与 timeout_seconds
 * 判定超时任务，并在事务内使用 FOR UPDATE SKIP LOCKED 抢占，避免多实例重复处理。
 * V2 保留十分钟上限；V3 使用独立运行期限与执行心跳，不按源片时长截断。
 * 未超过重试上限的任务回到 queued 并重新入队；达到上限的任务标记 failed。
 * 返回的 queued 任务由调用方决定入队方式（Redis 队列或进程内降级执行）。
 */
export async function sweepTimedOutGenerationTasks(limit = 50): Promise<{ result: TimeoutSweepResult; requeue: RequeueTarget[] }> {
  const result: TimeoutSweepResult = { scanned: 0, retried: 0, failed: 0, requeued: 0, inlineProcessed: 0 };

  const outcome = await withTransaction(async (client: PoolClient) => {
    await lockAccountLifecycle(client);
    const locked = await client.query<TimeoutRow>(
      `SELECT id,
              workspace_id AS "workspaceId",
              task_type AS "taskType",
              retry_count AS "retryCount",
              CASE WHEN parameters->>'renderMode' = 'ai-original' AND task_type IN ('frame-analysis', 'storyboard')
                THEN GREATEST(max_retries, 3) ELSE max_retries END AS "maxRetries",
              status,
              provider,
              model,
              prompt_version AS "promptVersion",
              (task_type='frame-analysis' AND parameters->>'workflowVersion'='2') AS "referenceAnalysis",
              (task_type='frame-analysis' AND parameters->>'analysisPipelineVersion'='3') AS "chunkedReference",
              (CASE WHEN parameters->>'analysisPipelineVersion'='3' THEN COALESCE(execution_heartbeat_at,updated_at) ELSE updated_at END + interval '2 minutes' <= now()) AS interrupted,
              (EXISTS(SELECT 1 FROM billing_reservations br WHERE br.task_id=generation_tasks.id)
                OR EXISTS(SELECT 1 FROM subscription_task_confirmations sc WHERE sc.task_id=generation_tasks.id)) AS billed
         FROM generation_tasks
        WHERE status = 'running'
          AND started_at IS NOT NULL
          AND (CASE WHEN task_type='frame-analysis' AND parameters->>'analysisPipelineVersion'='3'
            THEN COALESCE((SELECT r.deadline_at FROM reference_analysis_runs r WHERE r.task_id=generation_tasks.id AND r.workspace_id=generation_tasks.workspace_id),started_at+interval '4 hours')
            ELSE started_at + (CASE
            WHEN task_type='frame-analysis' AND parameters->>'workflowVersion'='2' THEN LEAST(timeout_seconds,600)
            WHEN parameters->>'renderMode' = 'ai-original' AND task_type IN ('frame-analysis', 'storyboard') THEN 1800
            ELSE timeout_seconds
          END * interval '1 second') END <= now()
            OR (task_type='frame-analysis' AND parameters->>'workflowVersion'='2'
              AND CASE WHEN parameters->>'analysisPipelineVersion'='3' THEN COALESCE(execution_heartbeat_at,updated_at) ELSE updated_at END + interval '2 minutes' <= now()))
        ORDER BY started_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [limit],
    );

    const rows = locked.rows ?? [];
    const requeue: RequeueTarget[] = [];
    for (const task of rows) {
      const accountAllowed = await canResumeAccountTask(client, task.id);
      const canRetry = accountAllowed && !task.referenceAnalysis && !task.billed && task.retryCount < task.maxRetries;
      const fromStatus = task.status;
      const toStatus = canRetry ? 'queued' : 'failed';
      const errorCode = !accountAllowed ? 'ACCOUNT_ACCESS_REVOKED' : task.referenceAnalysis && task.interrupted ? 'GENERATION_WORKER_INTERRUPTED' : task.chunkedReference ? 'ANALYSIS_BUDGET_EXCEEDED' : 'GENERATION_TIMEOUT';
      const errorMessage = !accountAllowed ? '账号或企业访问权限已撤销，已保留上游任务凭据，不再自动重新提交' : task.referenceAnalysis
        ? task.interrupted ? '参考分析执行进程已中断（超过 2 分钟无心跳）。已保留完成的检查点，请重试；不会自动重复提交模型'
          : task.chunkedReference ? '参考分析总执行预算已耗尽，已停止等待并保留片段结果，不会自动重复提交模型'
          : '参考分析超过执行时限（最长 10 分钟）仍未完成，已停止等待并保留检查点。请检查模型/语音服务后重试，不会自动重复提交模型'
        : canRetry
        ? `生成任务执行超时，已自动重新排队（第 ${task.retryCount + 1} 次重试，上限 ${task.maxRetries} 次）`
        : task.billed ? '已确认任务执行超时，结果待核对，未自动重复提交供应商'
          : `生成任务执行超时，且已达到最大重试次数 ${task.maxRetries}`;

      const updated = await client.query(
        `UPDATE generation_tasks
            SET status = $3,
                progress = CASE WHEN $3 = 'queued' THEN 0 ELSE progress END,
                retry_count = retry_count + CASE WHEN $3 = 'queued' THEN 1 ELSE 0 END,
                error_code = $4,
                error_message = $5,
                last_timeout_at = now(),
                started_at = NULL,
                updated_at = now()
          WHERE id = $1 AND workspace_id = $2 AND status = 'running'
        RETURNING id, retry_count AS "retryCount"`,
        [task.id, task.workspaceId, toStatus, canRetry ? null : errorCode, errorMessage],
      );
      if (!updated.rowCount) continue;

      const nextRetryCount = Number(updated.rows[0]?.retryCount ?? task.retryCount);

      await client.query(
        `INSERT INTO generation_task_events
           (task_id, actor_user_id, actor_type, action, from_status, to_status, details)
         VALUES ($1, NULL, 'system', $2, $3, $4, $5::jsonb)`,
        [
          task.id,
          canRetry ? 'retried' : 'timed_out',
          fromStatus,
          toStatus,
          JSON.stringify({ reason: errorCode, retryCount: nextRetryCount, maxRetries: task.maxRetries }),
        ],
      );

      await insertOutboxEvent(client, {
        workspaceId: task.workspaceId,
        topic: outboxTopics.generationTasks,
        eventType: canRetry ? outboxEventTypes.generationStarted : outboxEventTypes.generationFailed,
        idempotencyKey: outboxIdempotencyKey('generation.timeout', task.id, String(nextRetryCount), toStatus),
        payload: {
          taskId: task.id,
          taskType: task.taskType,
          fromStatus,
          toStatus,
          command: canRetry ? 'retry' : 'fail',
          errorCode,
          errorMessage,
          automatic: true,
        },
      });

      if (canRetry) {
        result.retried += 1;
        requeue.push({
          id: task.id,
          workspaceId: task.workspaceId,
          taskType: task.taskType,
          retryCount: nextRetryCount,
          provider: task.provider,
          model: task.model,
          promptVersion: task.promptVersion,
        });
      } else {
        result.failed += 1;
      }
    }
    result.scanned = rows.length;
    return { rows, requeue };
  });

  return { result, requeue: outcome.requeue };
}

/**
 * 扫描并把可重试的超时任务重新投递到生成队列。
 * Redis 未配置时与创建任务接口保持一致，退回进程内直接执行。
 */
export async function retryTimedOutGenerationTasks(limit = 50): Promise<TimeoutSweepResult> {
  const { result, requeue } = await sweepTimedOutGenerationTasks(limit);
  if (requeue.length === 0) return result;

  if (isRedisConfigured()) {
    for (const task of requeue) {
      try {
        await enqueueGenerationTask({ ...task, type: task.taskType });
        result.requeued += 1;
      } catch (error) {
        await recordGenerationEnqueueFailure(task.id, task.workspaceId);
        console.error('[generation-timeout] failed to requeue task', task.id, error);
      }
    }
    return result;
  }

  for (const task of requeue) {
    try {
      await processGenerationJob({
        data: {
          taskId: task.id,
          workspaceId: task.workspaceId,
          jobType: task.taskType,
          provider: task.provider,
          model: task.model,
          promptVersion: task.promptVersion,
        },
        log: async () => undefined,
        updateProgress: async () => undefined,
      } as never);
      result.inlineProcessed += 1;
    } catch (error) {
      console.error('[generation-timeout] inline retry failed', task.id, error);
    }
  }
  return result;
}
