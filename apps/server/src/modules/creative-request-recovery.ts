import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { audit, HttpError, idParams, uuidSchema, workspaceUser, writerRoles } from '../infrastructure/http.js';
import { withTransaction } from '../infrastructure/postgres.js';
import { ok } from '../types.js';

export async function unresolvedCreativeRequests(client: PoolClient, workspaceId: string, taskId: string) {
  return (await client.query(`SELECT r.id,r.variant_index,r.stage,r.started_at,r.error_code
    FROM generation_creative_requests r LEFT JOIN generation_creative_recoveries a ON a.request_id=r.id
    WHERE r.workspace_id=$1 AND r.task_id=$2 AND r.status IN ('running','unknown-execution')
      AND a.request_id IS NULL ORDER BY r.id`, [workspaceId, taskId])).rows;
}

export async function assertCreativeRetryAllowed(client: PoolClient, workspaceId: string, taskId: string) {
  if ((await unresolvedCreativeRequests(client, workspaceId, taskId)).length) {
    throw new HttpError(409, 'CREATIVE_RECOVERY_CONFIRMATION_REQUIRED', '上次创意请求的执行结果未知，请先确认可能重复计费，再授权重新请求');
  }
}

export async function acknowledgeCreativeRecovery(client: PoolClient, workspaceId: string, taskId: string, actorId: string, requestIds: string[]) {
  const task = (await client.query(`SELECT status,task_type,parameters FROM generation_tasks
    WHERE id=$1 AND workspace_id=$2 AND created_by=$3 FOR UPDATE`, [taskId, workspaceId, actorId])).rows[0];
  if (!task) throw new HttpError(404, 'TASK_NOT_FOUND');
  if (task.status !== 'failed' || task.task_type !== 'storyboard' || task.parameters?.creativePolicyVersion !== 1) {
    throw new HttpError(409, 'CREATIVE_RECOVERY_NOT_FAILED', '任务状态已变化，请刷新后重新确认');
  }
  const unresolved = await unresolvedCreativeRequests(client, workspaceId, taskId);
  if (!unresolved.length) {
    const acknowledged = (await client.query(`SELECT r.id FROM generation_creative_requests r
      JOIN generation_creative_recoveries a ON a.request_id=r.id WHERE r.workspace_id=$1 AND r.task_id=$2
      AND r.id=ANY($3::uuid[])`, [workspaceId, taskId, requestIds])).rows;
    if (requestIds.length > 0 && new Set(requestIds).size === requestIds.length && acknowledged.length === requestIds.length) return;
  }
  if (!unresolved.length || JSON.stringify(unresolved.map(row => row.id)) !== JSON.stringify([...requestIds].sort())) {
    throw new HttpError(409, 'CREATIVE_RECOVERY_CHANGED', '待核查请求已变化，请刷新后重新确认');
  }
  const counts = (await client.query(`SELECT r.variant_index,count(*)::int AS count FROM generation_creative_requests r
    JOIN generation_creative_recoveries a ON a.request_id=r.id WHERE r.workspace_id=$1 AND r.task_id=$2 GROUP BY r.variant_index`, [workspaceId, taskId])).rows;
  if (unresolved.some(row => Number(counts.find(count => count.variant_index === row.variant_index)?.count ?? 0) + unresolved.filter(entry => entry.variant_index === row.variant_index).length > 2)) {
    throw new HttpError(409, 'CREATIVE_RECOVERY_LIMIT_REACHED', '本版创意已达到人工恢复上限，请先联系管理员核查网关记录');
  }
  // Authorize a new call without asserting that the old call was free or unexecuted.
  await client.query(`INSERT INTO generation_creative_recoveries(request_id,acknowledged_by)
    SELECT id,$2 FROM generation_creative_requests WHERE id=ANY($1::uuid[])`, [requestIds, actorId]);
}

export async function registerCreativeRecoveryRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string } }>('/api/v1/generation-tasks/:id/creative-recovery-plan', { schema: { params: idParams } }, async request => {
    const user = await workspaceUser(request, writerRoles);
    if (!user.canGenerateVideo) throw new HttpError(403, 'VIDEO_GENERATION_DISABLED');
    return ok(request, await withTransaction(async client => {
      const task = (await client.query(`SELECT id FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND created_by=$3
        AND status='failed' AND task_type='storyboard' AND parameters->>'creativePolicyVersion'='1' FOR UPDATE`, [request.params.id, user.workspaceId, user.id])).rows[0];
      if (!task) throw new HttpError(409, 'CREATIVE_RECOVERY_NOT_FAILED', '任务不可恢复，请刷新后重试');
      return { requestIds: (await unresolvedCreativeRequests(client, user.workspaceId, task.id)).map(row => String(row.id)) };
    }));
  });
  app.post<{ Params: { id: string }; Body: { requestIds: string[]; confirmPossibleCharge: true } }>('/api/v1/generation-tasks/:id/creative-recovery', {
    schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['requestIds', 'confirmPossibleCharge'], properties: {
      requestIds: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: uuidSchema }, confirmPossibleCharge: { const: true },
    } } },
  }, async request => {
    const user = await workspaceUser(request, writerRoles);
    if (!user.canGenerateVideo) throw new HttpError(403, 'VIDEO_GENERATION_DISABLED');
    await withTransaction(async client => {
      await acknowledgeCreativeRecovery(client, user.workspaceId, request.params.id, user.id, request.body.requestIds);
      await audit(client, user.workspaceId, user.id, 'task.creative-recovery.acknowledged', 'generation_task', request.params.id, request.requestId);
    });
    return ok(request, { acknowledged: true });
  });
}
