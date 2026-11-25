import { getQueue } from './queues.js';
import { withTransaction } from '../postgres.js';

export function generationJobId(taskId: string, retryCount = 0, executionRecoveries = 0): string {
  return `generation-task-${taskId}-attempt-${retryCount}${executionRecoveries ? '-recovery-' + executionRecoveries : ''}`;
}

export async function enqueueGenerationTask(task: {
  id: string; workspaceId: string; type: string; retryCount?: number; executionRecoveries?: number;
  provider?: string | null; model?: string | null; promptVersion?: string | null;
}) {
  const queue = getQueue('generation');
  if (!queue) throw new Error('GENERATION_QUEUE_NOT_CONFIGURED');
  const jobId = generationJobId(task.id, task.retryCount, task.executionRecoveries);
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === 'completed' || state === 'failed') {
      await existing.remove();
    }
  }
  return queue.add('generation', {
    taskId: task.id, workspaceId: task.workspaceId, jobType: task.type,
    provider: task.provider ?? null, model: task.model ?? null, promptVersion: task.promptVersion ?? null,
  }, { jobId });
}

export async function recordGenerationEnqueueFailure(taskId: string, workspaceId: string) {
  await withTransaction(async client => {
    const failed = await client.query(`UPDATE generation_tasks SET status='failed',
      error_code='ASYNC_UNAVAILABLE', error_message=$3, updated_at=now()
      WHERE id=$1 AND workspace_id=$2 AND status='queued' RETURNING id`,
    [taskId, workspaceId, '分析或生成任务未能提交到后台队列，请稍后重试']);
    if (failed.rowCount) await client.query(`INSERT INTO generation_task_events
      (task_id,actor_type,action,from_status,to_status,details) VALUES($1,'system','failed','queued','failed','{"reason":"ASYNC_UNAVAILABLE"}'::jsonb)`, [taskId]);
  });
}
