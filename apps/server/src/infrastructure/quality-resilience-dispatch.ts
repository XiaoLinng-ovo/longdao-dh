import type { PoolClient } from 'pg';
import { query, withTransaction } from './postgres.js';
import { HttpError } from './http.js';
import { generationExecutionToken } from './generation-execution.js';

export const qualityDispatchLock = (workspaceId: string) => 'quality-resilience-dispatch:' + workspaceId;
export const qualityDispatchPausedCode = 'QUALITY_RESILIENCE_DISPATCH_PAUSED';

export async function readQualityDispatchControl(workspaceId: string, client?: PoolClient) {
  const execute = client ? client.query.bind(client) : query;
  return (await execute<{ paused: boolean; revision: number }>(
    'SELECT paused,revision FROM quality_resilience_dispatch_controls WHERE workspace_id=$1', [workspaceId]))?.rows[0]
    ?? { paused: false, revision: 0 };
}

/** The committed dispatch boundary orders against pause; never holds a DB lock across HTTP. */
export async function assertQualityDispatchAllowed(workspaceId: string, taskId: string, client?: PoolClient): Promise<void> {
  if (!client) return withTransaction(c => assertQualityDispatchAllowed(workspaceId, taskId, c));
  const policy = (await client.query(
    "SELECT input_snapshot->'outputQualityPolicy' AS policy FROM generation_tasks WHERE workspace_id=$1 AND id=$2",
    [workspaceId, taskId])).rows[0]?.policy;
  if (policy?.qualityResilienceVersion === undefined) return;
  if (policy.qualityResilienceVersion !== 2) throw new HttpError(409, 'QUALITY_RESILIENCE_VERSION_UNSUPPORTED');
  await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))', [qualityDispatchLock(workspaceId)]);
  if ((await readQualityDispatchControl(workspaceId, client)).paused)
    throw new HttpError(409, qualityDispatchPausedCode, '该策略的新付费派发已暂停；已提交请求、候选和金额占用保留，可继续查询和复用。');
}

export async function assertCurrentQualityDispatchAllowed() {
  const token = generationExecutionToken();
  if (!token) return;
  const task = (await query("SELECT id,workspace_id FROM generation_tasks WHERE execution_token=$1 AND status='running'", [token]))?.rows[0];
  if (!task) throw new HttpError(409, 'GENERATION_EXECUTION_REPLACED');
  await assertQualityDispatchAllowed(task.workspace_id, task.id);
}
