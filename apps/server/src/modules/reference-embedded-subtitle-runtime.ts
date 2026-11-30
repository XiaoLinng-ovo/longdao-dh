import { createHash } from 'node:crypto';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { withMediaTaskProgress } from '../infrastructure/media-task-progress.js';
import { extractReferenceEmbeddedSubtitles,validateEmbeddedSubtitles } from '../infrastructure/reference-embedded-subtitles.js';
import { beginReferenceRun,assertReferenceRun } from './reference-analysis-runtime.js';

export async function collectEmbeddedReferenceSubtitles(input:{workspaceId:string;taskId:string;bytes:Buffer;duration:number}){
  const task=(await query('SELECT parameters FROM generation_tasks WHERE workspace_id=$1 AND id=$2',[input.workspaceId,input.taskId]))?.rows[0];
  if(task?.parameters?.analysisPipelineVersion!==3||task.parameters.referenceEmbeddedSubtitleVersion!==1)throw new HttpError(409,'REFERENCE_EMBEDDED_SUBTITLE_POLICY_INVALID');
  const hash=createHash('sha256').update(input.bytes).digest('hex');
  const existing=(await query('SELECT binding,embedded_subtitle_evidence FROM reference_analysis_runs WHERE workspace_id=$1 AND task_id=$2',[input.workspaceId,input.taskId]))?.rows[0];
  const run=await beginReferenceRun(input.taskId,input.workspaceId,existing?.binding??hash+':embedded-track-v1',input.duration);
  await assertReferenceRun(run);
  if(existing?.embedded_subtitle_evidence!==null&&existing?.embedded_subtitle_evidence!==undefined)
    return validateEmbeddedSubtitles(existing.embedded_subtitle_evidence,input.duration,hash);
  const evidence=await withMediaTaskProgress(()=>assertReferenceRun(run),signal=>extractReferenceEmbeddedSubtitles(input.bytes,input.duration,hash,signal));
  await assertReferenceRun(run);
  const saved=await query("UPDATE reference_analysis_runs r SET embedded_subtitle_evidence=COALESCE(embedded_subtitle_evidence,$4::jsonb) FROM generation_tasks t WHERE r.id=$1 AND r.workspace_id=$2 AND r.owner_token=$3 AND t.id=r.task_id AND t.workspace_id=r.workspace_id AND t.execution_token=$3 AND t.status='running' AND r.deadline_at>now() AND r.lease_until>now() RETURNING embedded_subtitle_evidence",[run.id,input.workspaceId,run.token,JSON.stringify(evidence)]);
  if(!saved?.rowCount)throw new HttpError(409,'ANALYSIS_LEASE_LOST');
  return validateEmbeddedSubtitles(saved.rows[0].embedded_subtitle_evidence,input.duration,hash);
}
