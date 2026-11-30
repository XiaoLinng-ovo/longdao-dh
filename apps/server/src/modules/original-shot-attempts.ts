import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import type { VideoConfig, VideoJob } from '../infrastructure/ai-providers/video.js';
import { assertTaskProductFactsCurrent } from './product-fact-records.js';
import { generationExecutionToken } from '../infrastructure/generation-execution.js';
import { copyOriginalVideoQuotes } from './original-video-quote-observations.js';

export type ShotRequestSnapshot = {
  version: 1; prompt: string; seconds: number; model: string; size: string;
  audioMode: string | null; executionPolicy: string | null;
  referenceAssetId: string; referenceSha256: string;
  sourceConfigId: string | null; sourceRevision: number | null;
};

export async function ensureShotAttempt(shotId: string) {
  return withTransaction(async c => {
    const shot = (await c.query('SELECT current_attempt_id FROM fission_original_shots WHERE id=$1 FOR UPDATE', [shotId])).rows[0];
    if (!shot) throw new HttpError(409, 'VIDEO_SHOT_CHECKPOINT_MISSING');
    if (shot.current_attempt_id) return shot.current_attempt_id as string;
    const id = shotId;
    await c.query('INSERT INTO original_shot_attempts(id,shot_id,attempt_number) VALUES($1,$2,1)', [id, shotId]);
    await c.query('UPDATE fission_original_shots SET current_attempt_id=$2 WHERE id=$1', [shotId, id]);
    return id;
  });
}

export async function shotRequestSnapshot(input: {
  attemptId: string; workspaceId: string; taskId: string; prompt: string; reference: Buffer; seconds: number; config: VideoConfig;
}) {
  const attempt = (await query('SELECT request_snapshot FROM original_shot_attempts WHERE id=$1', [input.attemptId]))!.rows[0];
  if (attempt.request_snapshot) {
    const snapshot = attempt.request_snapshot as ShotRequestSnapshot;
    const c = input.config;
    if (snapshot.version !== 1 || snapshot.seconds !== input.seconds || snapshot.model !== c.model || snapshot.size !== c.size
      || snapshot.audioMode !== (c.audioMode ?? null) || snapshot.executionPolicy !== (c.executionPolicy ?? null)
      || snapshot.sourceConfigId !== (c.identity?.sourceConfigId ?? null) || snapshot.sourceRevision !== (c.identity?.sourceRevision ?? null)) {
      throw new HttpError(409, 'VIDEO_RETRY_SNAPSHOT_CHANGED', '原片段生成配置已变化，已阻止按原参数重试');
    }
    const asset = (await query("SELECT bucket,object_key FROM assets WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL", [snapshot.referenceAssetId, input.workspaceId]))?.rows[0];
    if (!asset) throw new HttpError(409, 'VIDEO_RETRY_REFERENCE_MISSING', '原片段参考图已不可用，未提交生成');
    const reference = await getObjectStorage().readObject(asset.bucket, asset.object_key, 10 * 1024 * 1024);
    if (createHash('sha256').update(reference).digest('hex') !== snapshot.referenceSha256) throw new HttpError(409, 'VIDEO_RETRY_REFERENCE_CHANGED', '原片段参考图内容发生变化，未提交生成');
    return { prompt: snapshot.prompt, reference };
  }
  const storage = getObjectStorage();
  const key = input.workspaceId + '/original-references/' + input.attemptId + '-' + randomUUID() + '.png';
  const uploaded = await storage.putObject({ objectKey: key, body: input.reference, mimeType: 'image/png' });
  await withTransaction(async c => {
    const row = (await c.query('SELECT request_snapshot,status FROM original_shot_attempts WHERE id=$1 FOR UPDATE', [input.attemptId])).rows[0];
    if (row.request_snapshot) return;
    if (row.status !== 'prepared') throw new HttpError(409, 'VIDEO_SUBMISSION_UNCERTAIN', '上次提交结果不明确，已阻止重新提交');
    const assetId = randomUUID();
    await c.query("INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,$3,$4,$5,'image','image/png',$6,'ready',$7::jsonb)",
      [assetId, input.workspaceId, storage.storageProvider, uploaded.bucket, key, input.reference.length, JSON.stringify({ kind: 'ai-shot-reference', taskId: input.taskId })]);
    const snapshot: ShotRequestSnapshot = { version: 1, prompt: input.prompt, seconds: input.seconds, model: input.config.model,
      size: input.config.size, audioMode: input.config.audioMode ?? null, executionPolicy: input.config.executionPolicy ?? null,
      referenceAssetId: assetId, referenceSha256: createHash('sha256').update(input.reference).digest('hex'),
      sourceConfigId: input.config.identity?.sourceConfigId ?? null, sourceRevision: input.config.identity?.sourceRevision ?? null };
    await c.query('UPDATE original_shot_attempts SET request_snapshot=$2::jsonb,updated_at=now() WHERE id=$1', [input.attemptId, JSON.stringify(snapshot)]);
  });
  // Reload the committed winner if two workers prepared this attempt concurrently.
  return shotRequestSnapshot(input);
}

export async function startShotSubmission(attemptId: string,beforeCommit?:(client:PoolClient)=>Promise<void>) {
  await withTransaction(async c=>{
    const shot=(await c.query('SELECT workspace_id,task_id FROM fission_original_shots WHERE current_attempt_id=$1',[attemptId])).rows[0];
    if(!shot)throw new HttpError(409,'VIDEO_SHOT_CHECKPOINT_MISSING');
      await assertQualityDispatchAllowed(shot.workspace_id,shot.task_id,c);
    const token=generationExecutionToken();
    if(token&&!(await c.query("SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3 FOR SHARE",[shot.task_id,shot.workspace_id,token])).rowCount)
      throw new HttpError(409,'GENERATION_EXECUTION_REPLACED','执行权已转移，未提交新镜头');
    await assertTaskProductFactsCurrent(c,shot.workspace_id,shot.task_id);
    const result = await c.query("UPDATE original_shot_attempts SET status='submitting',updated_at=now() WHERE id=$1 AND status='prepared' AND request_snapshot IS NOT NULL RETURNING id", [attemptId]);
    if (!result.rowCount) throw new HttpError(409, 'VIDEO_SUBMISSION_UNCERTAIN', '该片段尝试已提交或结果不明确，已阻止重复提交');
    await beforeCommit?.(c);
  });
}

export async function recordShotJob(attemptId: string, value: VideoJob) {
  await query("UPDATE original_shot_attempts SET provider_job_id=$2,status=$3,error_code=$4,error_message=$5,upstream_request_id=$6,updated_at=now() WHERE id=$1 AND status<>'stored'",
    [attemptId, value.id, value.status, value.error?.code ?? null, value.error?.message ?? null, value.error?.upstreamRequestId ?? null]);
}

export async function copyShotAttempts(c: PoolClient, fromTask: string, toTask: string) {
  const budget=(await c.query('SELECT source.budget_id,target.budget_id AS target_budget FROM fission_spend_task_links source LEFT JOIN fission_spend_task_links target ON target.task_id=$2 AND target.workspace_id=source.workspace_id WHERE source.task_id=$1',[fromTask,toTask])).rows[0];
  if(budget&&budget.budget_id!==budget.target_budget)throw new HttpError(409,'FISSION_SPEND_RECOVERY_LINK_REQUIRED','恢复任务须先继承原金额预算，未复制付费镜头凭据');
  const shots = (await c.query('SELECT id,workspace_id,current_attempt_id FROM fission_original_shots WHERE task_id=$1 ORDER BY variant_index,shot_index', [fromTask])).rows;
  for (const shot of shots) {
    const newShot = (await c.query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint,continuation_binding,enterprise_config_id,enterprise_config_revision) '
      + 'SELECT workspace_id,$2,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint,continuation_binding,enterprise_config_id,enterprise_config_revision FROM fission_original_shots WHERE id=$1 RETURNING id', [shot.id, toTask])).rows[0];
    const attempts = (await c.query('SELECT * FROM original_shot_attempts WHERE shot_id=$1 ORDER BY attempt_number', [shot.id])).rows;
    for (const a of attempts) {
      const id = randomUUID();
      await c.query('INSERT INTO original_shot_attempts(id,shot_id,attempt_number,status,provider_job_id,asset_id,request_snapshot,error_code,error_message,upstream_request_id,created_at,updated_at,spend_origin_attempt_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
        [id,newShot.id,a.attempt_number,a.status,a.provider_job_id,a.asset_id,a.request_snapshot,a.error_code,a.error_message,a.upstream_request_id,a.created_at,a.updated_at,a.spend_origin_attempt_id??a.id]);
      await copyOriginalVideoQuotes(c,shot.workspace_id,fromTask,toTask,a.id,id);
      if (a.id === shot.current_attempt_id) await c.query('UPDATE fission_original_shots SET current_attempt_id=$2 WHERE id=$1', [newShot.id,id]);
    }
  }
}
import { assertQualityDispatchAllowed } from '../infrastructure/quality-resilience-dispatch.js';
