import { withTransaction } from '../infrastructure/postgres.js';
import { generationExecutionToken } from '../infrastructure/generation-execution.js';
import { assertCurrentTaskAccess } from '../infrastructure/task-access-context.js';
import { HttpError } from '../infrastructure/http.js';
import { createHash } from 'node:crypto';

export async function saveQualityReport(input:{workspaceId:string;taskId:string;stage:'reference'|'creative'|'compiler'|'output';
  policyVersion:number;subject:unknown;decision:'qualified'|'qualified-with-warnings'|'insufficient'|'not-assessed';report:unknown}) {
  await assertCurrentTaskAccess();
  await withTransaction(async client=>{
  const task=await client.query("SELECT id FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3 FOR UPDATE",[input.taskId,input.workspaceId,generationExecutionToken()]);
  if(!task.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
  const saved=await client.query(
    "INSERT INTO generation_quality_reports(workspace_id,task_id,stage,policy_version,subject_hash,decision,report) SELECT $1,$2,$3,$4,$5,$6,$7::jsonb FROM generation_tasks t WHERE t.id=$2 AND t.workspace_id=$1 AND t.status='running' AND t.execution_token=$8 ON CONFLICT(task_id,stage,policy_version,subject_hash) DO UPDATE SET decision=EXCLUDED.decision,report=EXCLUDED.report RETURNING id",
    [input.workspaceId,input.taskId,input.stage,input.policyVersion,createHash('sha256').update(JSON.stringify(input.subject)).digest('hex'),input.decision,JSON.stringify(input.report),generationExecutionToken()]);
  if(!saved?.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
  });
}
