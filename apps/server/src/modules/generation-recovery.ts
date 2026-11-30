import { withTransaction } from '../infrastructure/postgres.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxTopics, outboxEventTypes } from '../infrastructure/outbox/events.js';
import { canResumeAccountTask, lockAccountLifecycle } from './account-lifecycle.js';

// Recover execution, not a rejected provider request. Paid shot checkpoints remain intact.
export async function recoverInterruptedGenerations(limit = 50) {
  return withTransaction(async client => {
    await lockAccountLifecycle(client);
    const tasks = await client.query<{ id: string; workspaceId: string; recoveries: number; snapshot: unknown; reference:boolean }>(
      `SELECT id, workspace_id AS "workspaceId", execution_recoveries AS recoveries, input_snapshot AS snapshot,
           (task_type='frame-analysis' AND parameters->>'analysisPipelineVersion'='3') AS reference
         FROM generation_tasks WHERE status='running'
           AND (task_type IN ('product-video','batch-fission') OR (task_type='frame-analysis' AND parameters->>'analysisPipelineVersion'='3'))
           AND parameters->>'renderMode'='ai-original'
           AND COALESCE(execution_heartbeat_at,updated_at) <= now()-interval '2 minutes'
           AND CASE WHEN task_type='frame-analysis' AND parameters->>'analysisPipelineVersion'='3'
             THEN COALESCE((SELECT r.deadline_at FROM reference_analysis_runs r WHERE r.task_id=generation_tasks.id AND r.workspace_id=generation_tasks.workspace_id),started_at+interval '4 hours')
             ELSE started_at + timeout_seconds * interval '1 second' END > now()
         ORDER BY updated_at LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit]);
    let recovered = 0, failed = 0;
    for (const task of tasks.rows) {
      const accountAllowed = await canResumeAccountTask(client, task.id);
      const safe = accountAllowed && (Boolean(task.snapshot) || task.reference) && task.recoveries < (task.reference ? 2 : 3);
      const code = !accountAllowed ? 'ACCOUNT_ACCESS_REVOKED' : task.reference || task.snapshot ? 'GENERATION_RECOVERY_EXHAUSTED' : 'GENERATION_INPUT_SNAPSHOT_REQUIRED';
      await client.query(
        `UPDATE generation_tasks SET status=$2, execution_token=NULL, execution_heartbeat_at=NULL,
          execution_recoveries=execution_recoveries+CASE WHEN $2='queued' THEN 1 ELSE 0 END,
          started_at=NULL, updated_at=now(), error_code=$3, error_message=$4 WHERE id=$1`,
        [task.id, safe ? 'queued' : 'failed', safe ? null : code,
          safe ? null : !accountAllowed ? '账号或企业访问权限已撤销，已保留上游任务凭据，不再自动恢复' : task.reference ? '参考分析连续中断，自动恢复预算已用尽；已保留片段账本和未知请求标识，未重复提交'
            : task.snapshot ? '执行进程连续中断，已保留镜头检查点，请检查服务后手动重试'
            : '执行进程已中断；历史任务缺少固定输入快照，已保留供应商检查点，请核对后手动恢复']);
      await client.query(
        `INSERT INTO generation_task_events(task_id,actor_type,action,from_status,to_status,details)
         VALUES($1,'system',$2,'running',$3,$4::jsonb)`,
        [task.id, safe ? 'retried' : 'failed', safe ? 'queued' : 'failed', JSON.stringify({ reason: 'execution_interrupted', recovery: task.recoveries + 1, providerCheckpointsPreserved: true })]);
      await insertOutboxEvent(client, {
        workspaceId: task.workspaceId, topic: outboxTopics.generationTasks,
        eventType: safe ? outboxEventTypes.generationRequested : outboxEventTypes.generationFailed,
        idempotencyKey: `generation.recovered:${task.id}:${task.recoveries + 1}`,
        payload: { taskId: task.id },
      });
      if (safe) recovered++; else failed++;
    }
    return { recovered, failed };
  });
}
