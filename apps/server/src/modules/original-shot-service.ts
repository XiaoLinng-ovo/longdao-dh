import {mediaTimingPolicyVersion,type MediaTimingPolicyVersion} from '../infrastructure/original-media-timing-policy.js';
import {extractOriginalBoundaryFrames} from '../infrastructure/original-boundary-frames.js';
import {readOriginalShotCache} from './original-shot-cache.js';
import {withMediaTaskProgress} from '../infrastructure/media-task-progress.js';
import {createHash} from 'node:crypto';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {getObjectStorage} from '../infrastructure/storage.js';
import {generateOriginalClip,VideoProviderError,type VideoConfig,type VideoDurationEvidence} from '../infrastructure/ai-providers/video.js';
import {videoRequestSpec} from '../infrastructure/ai-providers/video-request.js';
import {originalClipSeconds,type OriginalShot,type ProductBrief} from '../infrastructure/original-plan.js';
import {exactVideoClipSeconds} from '../infrastructure/ai-providers/video-duration.js';
import {HttpError} from '../infrastructure/http.js';
import type {PoolClient} from 'pg';
import {originalTransitionMode,continuationBinding,type OriginalContinuationBinding} from '../infrastructure/original-continuation.js';
import {prepareOriginalTailReference} from './original-tail-reference.js';
import {originalShotPrompt,originalShotPromptBody} from '../infrastructure/original-shot-prompt.js';
import {assertGenerationExecution,generationExecutionToken} from '../infrastructure/generation-execution.js';
import {ensureShotAttempt,shotRequestSnapshot,startShotSubmission,recordShotJob} from './original-shot-attempts.js';
import {saveQualityReport} from './generation-quality-reports.js';
import {recordOriginalVideoQuote} from './original-video-quote-observations.js';
import {prepareFissionVideoSpend} from './fission-video-spend-dispatch.js';

export function videoExecutionFingerprint(config: VideoConfig) {
  return createHash('sha256').update(JSON.stringify({ id:config.configId, source:config.identity?.legacySourceId??config.identity?.sourceConfigId,
    base:config.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, ''), model:config.model, key:config.apiKey, size:config.size, ...(config.audioMode?{audioMode:config.audioMode,executionPolicy:config.executionPolicy}:{}) })).digest('hex');
}

export async function assertOriginalVideoResume(workspaceId: string, taskId: string, config?: VideoConfig, client?: PoolClient, allowLegacyRejection = false) {
const sql = `SELECT s.provider_job_id AS job, s.asset_id AS asset, s.provider_config_fingerprint AS fingerprint, a.status AS attempt_status
    FROM fission_original_shots s LEFT JOIN original_shot_attempts a ON a.id=s.current_attempt_id WHERE s.workspace_id=$1 AND s.task_id=$2`;
  const result = client ? await client.query<{job:string|null;asset:string|null;fingerprint:string|null}>(sql,[workspaceId,taskId])
    : await query<{job:string|null;asset:string|null;fingerprint:string|null}>(sql,[workspaceId,taskId]);
const rows = (result?.rows ?? []) as Array<{job:string|null;asset:string|null;fingerprint:string|null;attempt_status?:string}>;
  const pending = rows.filter(row => !row.job && !row.asset && row.attempt_status !== 'prepared');
  if (pending.length && !(allowLegacyRejection && pending.length === 1 && !pending[0].fingerprint)) {
    throw new HttpError(409, 'VIDEO_SUBMISSION_UNCERTAIN', '上次镜头提交结果不明确，已阻止重复提交；请先联系管理员核对服务商任务');
  }
  const paid = rows.filter(row => row.job || row.asset);
  if (paid.some(row => !row.fingerprint || (config && row.fingerprint !== videoExecutionFingerprint(config)))) {
    throw new HttpError(409, 'VIDEO_RESUME_CONFIG_CHANGED', '已提交镜头的原连接无法确认或执行配置已变更，已停止重试；请联系管理员核对原服务商任务');
  }
  return paid.length > 0;
}

export function originalShotIdentity(input:{shot:OriginalShot;brief:ProductBrief;config:VideoConfig;continuation?:OriginalContinuationBinding}) {
  const {shot}=input;
  const legacyHash=createHash('sha256').update(JSON.stringify({shot,brief:input.brief,model:input.config.model,configId:input.config.configId,size:input.config.size})).digest('hex');
  const requestedSeconds=originalClipSeconds(shot.durationSeconds);
  const exactHash=createHash('sha256').update(JSON.stringify({legacyHash,durationPolicy:'exact-v1',requestedSeconds})).digest('hex');
  const executionHash=input.config.audioMode?createHash('sha256').update(JSON.stringify({exactHash,audioMode:input.config.audioMode,executionPolicy:input.config.executionPolicy,prompt:originalShotPrompt(shot,input.brief,Boolean(input.continuation?.predecessor),input.config.nativeAudio)})).digest('hex'):exactHash;
  const hash=input.continuation?createHash('sha256').update(JSON.stringify({exactHash:executionHash,continuation:continuationBinding(input.continuation)})).digest('hex'):executionHash;
  return {legacyHash,hash,requestedSeconds};
}

export async function originalShot(input:{workspaceId:string;taskId:string;variantIndex:number;shot:OriginalShot;brief:ProductBrief;reference:Buffer;config:VideoConfig;mediaTimingPolicyVersion?:MediaTimingPolicyVersion;onProgress:()=>Promise<void>;beforeFreshSubmission?:()=>Promise<void>;onProviderProgress?:(value:number|null)=>Promise<void>;onStage?:(stage:string)=>Promise<void>}) {
  const {workspaceId,taskId,variantIndex,shot}=input;
  const timingVersion=mediaTimingPolicyVersion(input.mediaTimingPolicyVersion);
  await assertGenerationExecution(taskId,workspaceId);
  if(input.config.audioMode && !input.config.nativeAudio)throw new HttpError(409,'ORIGINAL_NATIVE_DIRECTION_MISSING','原生音频执行依据缺失，尚未提交视频');
  await assertOriginalVideoResume(workspaceId,taskId,input.config);
  const fingerprint=videoExecutionFingerprint(input.config);
  const tail=originalTransitionMode(input.config.transitionMode)==='tail-reference';
  const prepared=tail?await prepareOriginalTailReference({...input,previousShotIndex:shot.index===1?null:shot.index-1,fingerprint}):null;
  const continuation=prepared?.binding;
  const {legacyHash,hash,requestedSeconds}=originalShotIdentity({...input,continuation});
  await input.onProgress();
  const inserted=await withTransaction(async c=>{
    if(generationExecutionToken()) {
      const owner=await c.query("SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3 FOR SHARE",[taskId,workspaceId,generationExecutionToken()]);
      if(!owner.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED','任务已由其他执行进程接管，停止创建镜头检查点');
    }
    return c.query<{id:string}>(`INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_config_fingerprint,continuation_binding,enterprise_config_id,enterprise_config_revision) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) ON CONFLICT(task_id,variant_index,shot_index) DO NOTHING RETURNING id`,[workspaceId,taskId,variantIndex,shot.index,hash,fingerprint,continuation?JSON.stringify(continuation):null,input.config.identity?.enterpriseRevision!==undefined?input.config.identity.sourceConfigId:null,input.config.identity?.enterpriseRevision!==undefined?input.config.identity.sourceRevision:null]);
  });
  const state=(await query<{id:string;attemptStatus:string|null;planHash:string;providerJobId:string|null;assetId:string|null;fingerprint:string|null;binding:unknown}>(`SELECT id,(SELECT status FROM original_shot_attempts WHERE id=current_attempt_id) AS "attemptStatus",plan_hash AS "planHash",provider_job_id AS "providerJobId",asset_id AS "assetId",provider_config_fingerprint AS fingerprint,continuation_binding AS binding FROM fission_original_shots WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 AND shot_index=$4`,[workspaceId,taskId,variantIndex,shot.index]))?.rows[0];
  if(!state||(state.planHash!==hash&&(tail||Boolean(input.config.audioMode)||state.planHash!==legacyHash)))throw new HttpError(409,'VIDEO_CONTINUATION_DEPENDENCY_CHANGED',`第 ${variantIndex} 版镜头 ${shot.index} 及后续镜头受影响：脚本、接续模式或前段指纹不匹配；已停止复用，不会自动重做已付费镜头`);
  if(tail&&JSON.stringify(continuationBinding(state.binding))!==JSON.stringify(continuation))throw new HttpError(409,'VIDEO_CONTINUATION_DEPENDENCY_CHANGED','尾帧接续断点依赖不匹配，已停止复用，不会自动重做已付费镜头');
  if(state.fingerprint!==fingerprint)throw new HttpError(409,'VIDEO_RESUME_CONFIG_CHANGED','已提交镜头的原执行配置与当前配置不一致');
  // Existing paid jobs keep their original request duration; new jobs never round up.
  const legacy=state.planHash===legacyHash;
  const clipSeconds=legacy?(requestedSeconds<=4?4:requestedSeconds<=8?8:12):requestedSeconds;
  let requestSpec: ReturnType<typeof videoRequestSpec> = null;
  const storage=getObjectStorage();
  if(state.assetId){
    await input.onStage?.('校验并复用已生成镜头');
    const {bytes,boundaryFrames}=await withMediaTaskProgress(input.onProgress,signal=>readOriginalShotCache({workspaceId,assetId:state.assetId!,clipSeconds,mediaTimingPolicyVersion:timingVersion,backfill:true,onStage:input.onStage,signal}));
    return{bytes,providerJobId:state.providerJobId!,generatedAssetId:state.assetId,generatedSeconds:clipSeconds,boundaryFrames,continuation};
  }
  if(!inserted?.rowCount&&!state.providerJobId&&state.attemptStatus!=='prepared')throw new Error('上次镜头提交结果不明确，为避免重复付费，请检查服务商任务后创建新任务');
  const prompt=originalShotPrompt(shot,input.brief,Boolean(continuation?.predecessor),input.config.nativeAudio);
  const attemptId=await ensureShotAttempt(state.id);
  const requestInput=state.providerJobId?{prompt,reference:prepared?.reference??input.reference}
    :await shotRequestSnapshot({attemptId,workspaceId,taskId,prompt,reference:prepared?.reference??input.reference,seconds:clipSeconds,config:input.config});
  const durationSubject={kind:'reported-media-duration',attemptId};
  const previousDurationEvidence=timingVersion>=2&&state.providerJobId&&generationExecutionToken()
    ? (await query<{report:VideoDurationEvidence}>("SELECT report FROM generation_quality_reports WHERE task_id=$1 AND workspace_id=$2 AND stage='compiler' AND policy_version=2 AND subject_hash=$3",
      [taskId,workspaceId,createHash('sha256').update(JSON.stringify(durationSubject)).digest('hex')]))?.rows[0]?.report : undefined;
  let submissionStarted=false;
  const budgetedTask=!!(await query('SELECT 1 FROM fission_spend_task_links WHERE workspace_id=$1 AND task_id=$2',[workspaceId,taskId]))?.rowCount;
  let videoSpend:Awaited<ReturnType<typeof prepareFissionVideoSpend>>=null;
  const clip=await (async()=>{
    if(!state.providerJobId) {
      exactVideoClipSeconds(clipSeconds,input.config.model);
      requestSpec=videoRequestSpec(input.config);
      const compiled=originalShotPromptBody(requestInput.prompt);
      if(compiled.executionMapping&&generationExecutionToken())await saveQualityReport({workspaceId,taskId,stage:'compiler',policyVersion:1,
        subject:{variantIndex,shotIndex:shot.index,attemptId,promptSha256:createHash('sha256').update(requestInput.prompt).digest('hex')},decision:'qualified',
        report:{manifest:compiled.executionMapping,hash:compiled.executionMappingSha256,adapterContract:{model:input.config.model,size:input.config.size,seconds:clipSeconds,
          requestSpec,sourceRevision:input.config.identity?.sourceRevision??null,executionFingerprint:fingerprint}}});
    }
    const quoteJournalVersion=state.providerJobId?undefined:(await query("SELECT parameters->'videoQuoteJournalVersion' AS version FROM generation_tasks WHERE id=$1 AND workspace_id=$2",[taskId,workspaceId]))?.rows[0]?.version;
    if(quoteJournalVersion!==undefined&&quoteJournalVersion!==null&&quoteJournalVersion!==1)throw new HttpError(409,'VIDEO_QUOTE_POLICY_UNSUPPORTED','冻结的报价留存策略版本不受支持，尚未提交新镜头');
    if(!state.providerJobId){
      if(budgetedTask&&quoteJournalVersion!==1)throw new HttpError(409,'FISSION_SPEND_VIDEO_QUOTE_JOURNAL_REQUIRED');
      videoSpend=await prepareFissionVideoSpend({workspaceId,taskId,attemptId,seconds:clipSeconds,config:input.config});
    }
    const generate=()=>generateOriginalClip({config:input.config,mediaTimingPolicyVersion:timingVersion,previousDurationEvidence,
      onDurationEvidence:generationExecutionToken()?async evidence=>{await saveQualityReport({workspaceId,taskId,stage:'compiler',policyVersion:2,
        subject:durationSubject,decision:'not-assessed',report:evidence});}:undefined,...requestInput,seconds:clipSeconds,existingJobId:state.providerJobId??undefined,idempotencyKey:attemptId,
      onQuoteEvidence:quoteJournalVersion===1?async evidence=>{await recordOriginalVideoQuote({workspaceId,taskId,attemptId,evidence});await videoSpend?.observeQuote(evidence);}:undefined,
      onSubmitting:async()=>{await input.beforeFreshSubmission?.();if(videoSpend)await videoSpend.start();else await startShotSubmission(attemptId);submissionStarted=true;},
      onJobStatus:async value=>{await recordShotJob(attemptId,value);},onProgress:input.onProgress,onProviderProgress:input.onProviderProgress,onStage:input.onStage,
      onSubmitted:async id=>{await recordShotJob(attemptId,{id,status:'queued'});await query(`UPDATE fission_original_shots SET provider_job_id=$5,updated_at=now() WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 AND shot_index=$4 AND current_attempt_id=$6`,[workspaceId,taskId,variantIndex,shot.index,id,attemptId]);await videoSpend?.identify(id);}});
    return videoSpend?videoSpend.run(generate):generate();
  })().catch(async error=>{
    await videoSpend?.failed();
    if(error instanceof VideoProviderError) {
      error.configuration={model:input.config.model,sourceConfigId:input.config.identity?.sourceConfigId??null,
        sourceName:input.config.identity?.sourceName??null,sourceRevision:input.config.identity?.sourceRevision??null,configUpdatedAt:input.config.identity?.configUpdatedAt??null,
        size:input.config.size,seconds:clipSeconds,...requestSpec,variantIndex,shotIndex:shot.index,attemptId};
      if(error.contentRejectionReason)await query(
        `UPDATE generation_tasks SET provider_result=COALESCE(provider_result,'{}'::jsonb)||jsonb_build_object('metadata',
          COALESCE(provider_result->'metadata','{}'::jsonb)||jsonb_build_object('videoAttempt',$3::jsonb)) WHERE id=$1 AND workspace_id=$2`,
        [taskId,workspaceId,JSON.stringify({...error.configuration,stage:error.stage,upstreamCode:error.upstreamCode,
          upstreamRequestId:error.upstreamRequestId,contentRejectionReason:error.contentRejectionReason,failedAt:new Date().toISOString()})]);
    }
    if(submissionStarted)await query("UPDATE original_shot_attempts SET status=$2,updated_at=now() WHERE id=$1 AND provider_job_id IS NULL",[attemptId,error instanceof VideoProviderError&&error.submissionRejected?'prepared':'unknown']);
    // Only this invocation's fresh checkpoint can be cleared before dispatch or after a confirmed rejection.
    if(!budgetedTask&&inserted?.rows[0] && (!submissionStarted || error instanceof VideoProviderError && error.submissionRejected)) {
      await withTransaction(async c=>{
        // Serialize with startShotSubmission: a competing submitter may already own this attempt.
        const attempt=(await c.query('SELECT status FROM original_shot_attempts WHERE id=$1 FOR UPDATE',[attemptId])).rows[0];
        if(attempt?.status==='prepared')await c.query('DELETE FROM fission_original_shots WHERE id=$1 AND workspace_id=$2 AND current_attempt_id=$3 AND provider_job_id IS NULL AND asset_id IS NULL',[inserted.rows[0].id,workspaceId,attemptId]);
      });
    }
    throw error;
  });
  await input.onStage?.('校验已生成镜头');
  await input.onProgress();
  await input.onStage?.('提取真实首尾帧并记录内容指纹');
  const {manifest:boundaryFrames}=await withMediaTaskProgress(input.onProgress,signal=>extractOriginalBoundaryFrames(clip.bytes,clipSeconds,signal,timingVersion));
  await input.onProgress();
  await input.onStage?.('保存已生成镜头');
  const execution=generationExecutionToken();
  const key=`${workspaceId}/original-shots/${taskId}/${variantIndex}-${shot.index}${execution?'-'+execution:''}.mp4`;
  const uploaded=await storage.putObject({objectKey:key,body:clip.bytes,mimeType:'video/mp4'});
  const assetId=await withTransaction(async c=>{
    if(generationExecutionToken()) {
      const owner=await c.query("SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3 FOR SHARE",[taskId,workspaceId,generationExecutionToken()]);
      if(!owner.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED','任务已由其他执行进程接管，停止写入镜头缓存');
    }
    const r=await c.query<{id:string}>(`INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,$3,$4,'video','video/mp4',$5,'ready',$6::jsonb) RETURNING id`,[workspaceId,storage.storageProvider,uploaded.bucket,key,clip.bytes.length,JSON.stringify({kind:'ai-original-shot',generationTaskId:taskId,variantIndex,shotIndex:shot.index,providerJobId:clip.providerJobId,planHash:state.planHash,model:input.config.model,...(input.config.audioMode?{audioMode:input.config.audioMode,executionPolicy:input.config.executionPolicy,submittedPrompt:requestInput.prompt,promptSha256:createHash('sha256').update(requestInput.prompt).digest('hex')}:{}),requestedSeconds:clipSeconds,...(timingVersion>=2?{mediaTimingPolicyVersion:timingVersion,reportedDurationEvidence:clip.durationEvidence,measuredContainerSeconds:boundaryFrames.durationSeconds}:{}),durationPolicy:legacy?'legacy-rounded':'exact-v1',referenceImageAssetIds:input.brief.imageAssetIds,boundaryFrames})]);
    await c.query(`UPDATE assets SET metadata=metadata||$3::jsonb WHERE id=$1 AND workspace_id=$2`,[r.rows[0].id,workspaceId,JSON.stringify({transitionMode:tail?'tail-reference':'cut',...(continuation?{continuation}:{})})]);
    const attached=await c.query(`UPDATE fission_original_shots SET asset_id=$5,updated_at=now() WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 AND shot_index=$4 AND current_attempt_id=$6 RETURNING id`,[workspaceId,taskId,variantIndex,shot.index,r.rows[0].id,attemptId]);
    if(!attached.rowCount)throw new HttpError(409,'VIDEO_ATTEMPT_REPLACED','当前片段已由新的生成尝试接管，旧结果不会覆盖');
    await c.query("UPDATE original_shot_attempts SET asset_id=$2,status='stored',updated_at=now() WHERE id=$1",[attemptId,r.rows[0].id]);return r.rows[0].id;
  });
  return{...clip,generatedAssetId:assetId,generatedSeconds:clipSeconds,boundaryFrames,continuation};
}
