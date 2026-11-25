import { randomUUID } from 'node:crypto';
import { isLegacyRejectedVideoSubmission } from '../infrastructure/ai-providers/video-submission.js';
import type { PoolClient } from 'pg';
import { HttpError } from '../infrastructure/http.js';
import { readVideoJob, type VideoJob } from '../infrastructure/ai-providers/video.js';
import { videoConfig } from './fission-original.js';
import { videoExecutionFingerprint } from './original-shot-service.js';

export type ShotRetryEntry = {
  shotId: string; variantIndex: number; shotIndex: number; attemptId: string | null;
  providerJobId: string | null; action: 'reuse' | 'resume' | 'download' | 'regenerate' | 'submit';
  errorCode?: string; reason?: string; upstreamRequestId?: string; legacySnapshot?: boolean; terminalStatus?: 'failed' | 'cancelled';
};
export type ShotRetryPlan = { shots: ShotRetryEntry[]; reusableShots: number; regenerateShots: number;
  resumeShots: number; downloadShots: number; newShots: number; legacySnapshot: boolean; localProcessingOnly: boolean };

export function shotRetryAction(asset: string | null, job: VideoJob | null, prepared = false): ShotRetryEntry['action'] {
  if (asset) return 'reuse';
  if (!job) {
    if (prepared) return 'submit';
    throw new HttpError(409, 'VIDEO_SUBMISSION_UNCERTAIN', '片段提交结果不明确，请先核对算力平台；不会重复提交');
  }
  if (job.status === 'failed' || job.status === 'cancelled') return 'regenerate';
  if (job.status === 'completed') return 'download';
  return 'resume';
}

/** Planning only performs authenticated GETs; no checkpoint changes and no model submissions. */
export async function planOriginalShotRetry(c: PoolClient, workspaceId: string, taskId: string): Promise<ShotRetryPlan> {
  const task = (await c.query('SELECT parameters,input_snapshot,error_code,error_message FROM generation_tasks WHERE id=$1 AND workspace_id=$2', [taskId,workspaceId])).rows[0];
  if (!task) throw new HttpError(404, 'TASK_NOT_FOUND');
  const states = (await c.query('SELECT s.*,a.status AS attempt_status,a.request_snapshot FROM fission_original_shots s LEFT JOIN original_shot_attempts a ON a.id=s.current_attempt_id WHERE s.task_id=$1 AND s.workspace_id=$2 ORDER BY s.variant_index,s.shot_index', [taskId,workspaceId])).rows;
  const shots: ShotRetryEntry[] = [];
  const empty=states.filter(s=>!s.asset_id&&!s.provider_job_id&&s.attempt_status!=='prepared');
  // Only the historical single empty marker backed by a definite rejection is safe.
  const rejected=empty.length===1&&!empty[0].provider_config_fingerprint&&isLegacyRejectedVideoSubmission(task.error_code,task.error_message)?empty[0].id:null;
  const config = states.some(s=>!s.asset_id && s.provider_job_id) ? await videoConfig(workspaceId, task.parameters, taskId) : null;
  for (const s of states) {
    let job: VideoJob | null = null;
    if (!s.asset_id && s.provider_job_id) {
      if (!config || s.provider_config_fingerprint !== videoExecutionFingerprint(config)) throw new HttpError(409,'VIDEO_RESUME_CONFIG_CHANGED','原片段执行配置无法确认，已阻止重试');
      job = await readVideoJob(config,s.provider_job_id);
      if (job.id !== s.provider_job_id) throw new HttpError(409,'VIDEO_RETRY_JOB_MISMATCH','上游返回的任务号不匹配，已阻止重新生成');
    }
    const action = shotRetryAction(s.asset_id, job, s.attempt_status === 'prepared'||s.id===rejected);
    if (action === 'regenerate' && !task.input_snapshot) throw new HttpError(409,'VIDEO_RETRY_SNAPSHOT_REQUIRED','历史任务缺少固定输入快照，不能保证原参数重试；请重新确认分镜后创建任务');
    shots.push({ shotId:s.id, variantIndex:s.variant_index, shotIndex:s.shot_index, attemptId:s.current_attempt_id,
      providerJobId:s.provider_job_id, action, ...(action==='regenerate'?{legacySnapshot:!s.request_snapshot,terminalStatus:job!.status as 'failed' | 'cancelled'}:{}),
      ...(job?.error?{errorCode:job.error.code,reason:job.error.message}: {}) });
  }
  const board = task.parameters.confirmedStoryboard;
  const variants = board?.variants ?? (board?.shots ? [board] : []);
  const total = variants.reduce((n: number, p: {shots?: unknown[]})=>n+(p.shots?.length ?? 0),0);
  return { shots, reusableShots:shots.filter(s=>s.action==='reuse').length, regenerateShots:shots.filter(s=>s.action==='regenerate').length,
    resumeShots:shots.filter(s=>s.action==='resume').length, downloadShots:shots.filter(s=>s.action==='download').length,
    newShots:Math.max(0,total-shots.length)+shots.filter(s=>s.action==='submit').length,
    legacySnapshot:shots.some(s=>s.legacySnapshot), localProcessingOnly:total>0&&shots.length===total&&shots.every(s=>s.action==='reuse') };
}

/** Call only within the confirmed retry transaction, before queuing the worker. */
export async function applyOriginalShotRetry(c: PoolClient, workspaceId: string, taskId: string, plan: ShotRetryPlan) {
  for (const entry of plan.shots.filter(s=>s.action==='regenerate')) {
    const s = (await c.query('SELECT * FROM fission_original_shots WHERE id=$1 AND task_id=$2 AND workspace_id=$3 FOR UPDATE', [entry.shotId,taskId,workspaceId])).rows[0];
    if (!s || s.asset_id || s.provider_job_id !== entry.providerJobId || s.current_attempt_id !== entry.attemptId) throw new HttpError(409,'VIDEO_RETRY_PLAN_CHANGED','片段状态已变化，请重新确认重试计划');
    const old = s.current_attempt_id ? (await c.query('SELECT * FROM original_shot_attempts WHERE id=$1 FOR UPDATE',[s.current_attempt_id])).rows[0] : null;
    if (old) await c.query("UPDATE original_shot_attempts SET status=$4,error_code=$2,error_message=$3,updated_at=now() WHERE id=$1",[old.id,entry.errorCode??null,entry.reason??null,entry.terminalStatus??'failed']);
    else await c.query("INSERT INTO original_shot_attempts(shot_id,attempt_number,status,provider_job_id,error_code,error_message) VALUES($1,1,'failed',$2,$3,$4)",[s.id,s.provider_job_id,entry.errorCode??null,entry.reason??null]);
    const next = Number((await c.query('SELECT max(attempt_number) AS n FROM original_shot_attempts WHERE shot_id=$1',[s.id])).rows[0].n)+1;
    const id = randomUUID();
    await c.query("INSERT INTO original_shot_attempts(id,shot_id,attempt_number,status,request_snapshot) VALUES($1,$2,$3,'prepared',$4)",[id,s.id,next,old?.request_snapshot??null]);
    await c.query('UPDATE fission_original_shots SET current_attempt_id=$2,provider_job_id=NULL,updated_at=now() WHERE id=$1',[s.id,id]);
  }
}
