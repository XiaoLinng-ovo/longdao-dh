import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { generationExecutionToken } from '../infrastructure/generation-execution.js';
import { assertCurrentTaskAccess } from '../infrastructure/task-access-context.js';
import { referenceAnalysisPolicy as policy, planReferenceAudio, validateReferenceMedia, type AudioChunkPlan } from '../infrastructure/reference-analysis-policy.js';
import { withReferenceAudio, isSilentReferenceWav, mergeReferenceAudio } from '../infrastructure/reference-audio.js';
import { transcribeSpeech, validateTranscript,isSpeechExecutionUnknown, type SpeechConfig, type Transcript } from '../infrastructure/ai-providers/speech.js';
import { transcriptBinding } from '../infrastructure/transcript-checkpoint.js';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { readTranscriptionResult } from '../infrastructure/ai-providers/speech.js';
import {referenceSpeechRequestKey} from '../infrastructure/reference-speech-request-key.js';
import { nativeRangeSilent,validateNativeAudioSurvey,type NativeAudioSurvey } from '../infrastructure/reference-native-audio.js';
import { needsBoundaryRecovery,boundaryCandidateSupported,boundaryInputFingerprint } from '../infrastructure/reference-boundary-recovery.js';

type Run = { id: string; workspaceId: string; taskId: string; token: string };
type Chunk = { id: string; status: string; attempts: number; result: { transcript: Transcript | null; silent: boolean } | null; safe: boolean };

export async function assertReferenceRetryCloneable(client: import('pg').PoolClient, workspaceId: string, taskId: string) {
  const task = (await client.query('SELECT task_type,parameters FROM generation_tasks WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [workspaceId,taskId])).rows[0];
  if (!task) throw new HttpError(404,'TASK_NOT_FOUND');
  if (task.task_type !== 'frame-analysis' || task.parameters?.analysisPipelineVersion !== 3) return;
  // The run owns the deadline and every external request key; copying only provider_result loses both.
  const started = await client.query('SELECT 1 FROM reference_analysis_runs WHERE workspace_id=$1 AND task_id=$2', [workspaceId,taskId]);
  if (started.rowCount) throw new HttpError(409,'REFERENCE_RETRY_REQUIRES_ORIGINAL_TASK','解析已有执行凭据，不能复制成新任务重复调用；请在原任务恢复并核对企业订阅，已有检查点已保留');
}

export async function beginReferenceRun(taskId: string, workspaceId: string, binding: string, duration: number): Promise<Run> {
  const token = generationExecutionToken();
  if (!token) throw new HttpError(409,'ANALYSIS_EXECUTION_REQUIRED');
  validateReferenceMedia(duration, 1);
  return withTransaction(async c => {
    const task = await c.query("SELECT id FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND execution_token=$3 AND status='running' FOR UPDATE", [taskId,workspaceId,token]);
    if (!task.rowCount) throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
    await c.query(
      `INSERT INTO reference_analysis_runs(task_id,workspace_id,binding,policy,duration_seconds,owner_token,deadline_at,lease_until)
       VALUES($1,$2,$3,$4::jsonb,$5,$6,now()+$7*interval '1 second',now()+$8*interval '1 second')
       ON CONFLICT(task_id) DO NOTHING`,
      [taskId,workspaceId,binding,JSON.stringify(policy),duration,token,policy.parentRunBudgetSeconds,policy.leaseSeconds]);
    const run = (await c.query<{id:string;binding:string;expired:boolean}>(
      "SELECT id,binding,deadline_at<=now() AS expired FROM reference_analysis_runs WHERE task_id=$1 AND workspace_id=$2 FOR UPDATE", [taskId,workspaceId])).rows[0];
    if (!run || run.binding !== binding) throw new HttpError(409,'ANALYSIS_BINDING_CHANGED','参考音轨或识别配置已变化，请创建新分析，旧检查点已保留');
    if (run.expired) throw new HttpError(409,'ANALYSIS_BUDGET_EXCEEDED','参考分析总预算已耗尽，已保留完成片段');
    await c.query("UPDATE reference_analysis_runs SET owner_token=$3,lease_until=now()+$4*interval '1 second',heartbeat_at=now() WHERE id=$1 AND workspace_id=$2",[run.id,workspaceId,token,policy.leaseSeconds]);
    // A crashed synchronous request has no queryable job ID. Quarantine instead of immediately submitting again.
    await c.query("UPDATE reference_analysis_chunks SET status='unknown-execution',error_code='ANALYSIS_EXECUTION_UNKNOWN',safe_after=GREATEST(COALESCE(safe_after,started_at+$4*interval '1 second'),now()) WHERE run_id=$1 AND workspace_id=$2 AND status='running' AND owner_token<>$3", [run.id,workspaceId,token,policy.unknownExecutionWaitSeconds]);
    return { id:run.id,workspaceId,taskId,token };
  });
}

export async function assertReferenceRun(run: Run) {
  await assertCurrentTaskAccess();
  const owned = await query(
    `SELECT 1 FROM reference_analysis_runs r JOIN generation_tasks t ON t.id=r.task_id AND t.workspace_id=r.workspace_id
     WHERE r.id=$1 AND r.workspace_id=$2 AND r.owner_token=$3 AND r.deadline_at>now() AND r.lease_until>now()
       AND t.status='running' AND t.execution_token=$3`,[run.id,run.workspaceId,run.token]);
  if (!owned?.rowCount) throw new HttpError(409,'ANALYSIS_LEASE_LOST','参考分析已停止、预算耗尽或执行权已转移');
}

export async function claimReferenceChunk(run: Run, plan: AudioChunkPlan, kind: 'audio'|'visual'|'repair'|'fusion'|'ocr'|'boundary'|'primary-repair'|'secondary-repair'='audio', allowReconcile=false,reuseFailed=false,allowModelReceiptRecovery=false) {
  await assertReferenceRun(run);
  return withTransaction(async c => {
    // Serialize ownership with recovery; a stale worker cannot start a new provider call.
    const task = await c.query("SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND execution_token=$3 AND status='running' FOR UPDATE",[run.taskId,run.workspaceId,run.token]);
    if (!task.rowCount) throw new HttpError(409,'ANALYSIS_LEASE_LOST');
    const current = await c.query('SELECT 1 FROM reference_analysis_runs WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND deadline_at>now() AND lease_until>now() FOR UPDATE',[run.id,run.workspaceId,run.token]);
    if (!current.rowCount) throw new HttpError(409,'ANALYSIS_LEASE_LOST');
    if(['repair','boundary','primary-repair','secondary-repair'].includes(kind)) {
      const budget=(await c.query<{total:number;existing:boolean}>("SELECT count(*)::int AS total,bool_or(chunk_key=$3 AND kind=$4) AS existing FROM reference_analysis_chunks WHERE run_id=$1 AND workspace_id=$2 AND kind IN ('repair','boundary','primary-repair','secondary-repair')",[run.id,run.workspaceId,plan.key,kind])).rows[0];
      if(!budget.existing&&budget.total>=policy.maxLocalAudioRepairs)throw new HttpError(409,'ANALYSIS_REPAIR_BUDGET_EXCEEDED','局部识别恢复预算已用尽，已保留原句和候选证据');
    }
    await c.query(
      `INSERT INTO reference_analysis_chunks(run_id,workspace_id,kind,chunk_key,start_seconds,end_seconds,input_start_seconds,input_end_seconds)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(run_id,kind,chunk_key) DO NOTHING`,
      [run.id,run.workspaceId,kind,plan.key,plan.start,plan.end,plan.inputStart,plan.inputEnd]);
    const row = (await c.query<Chunk>("SELECT id,status,attempts,result,(safe_after IS NULL OR safe_after<=now()) AS safe FROM reference_analysis_chunks WHERE run_id=$1 AND workspace_id=$2 AND kind=$3 AND chunk_key=$4 FOR UPDATE",[run.id,run.workspaceId,kind,plan.key])).rows[0];
    if (row.status === 'succeeded') return { ...row, reused:true,reconcile:false };
    if(allowModelReceiptRecovery&&['visual','fusion'].includes(kind)&&['failed','running','unknown-execution'].includes(row.status)){
      const receipt=await c.query("SELECT 1 FROM reference_model_requests r JOIN generation_tasks t ON t.id=r.task_id AND t.workspace_id=r.workspace_id WHERE r.workspace_id=$1 AND r.task_id=$2 AND r.request_slot=$3 AND r.status IN ('succeeded','failed') AND t.parameters->>'referenceModelJournalVersion'='1'",[run.workspaceId,run.taskId,plan.key]);
      if(receipt.rowCount){await c.query("UPDATE reference_analysis_chunks SET status='running',owner_token=$2,finished_at=NULL,error_code=NULL WHERE id=$1",[row.id,run.token]);return {...row,reused:false,reconcile:false};}
    }
    if(row.status==='failed'&&reuseFailed&&['primary-repair','secondary-repair'].includes(kind))return {...row,reused:false,reconcile:false,failed:true as const};
    if (row.status === 'unknown-execution' && allowReconcile) {
      await c.query('UPDATE reference_analysis_chunks SET owner_token=$2 WHERE id=$1',[row.id,run.token]);
      return { ...row,reused:false,reconcile:true };
    }
    if (row.status === 'running' || row.status === 'unknown-execution') throw new HttpError(409,'ANALYSIS_EXECUTION_UNKNOWN','上次识别仍可能在运行，需核对执行状态，已暂停重复调用');
    if (row.attempts >= (['fusion','ocr','boundary','primary-repair','secondary-repair'].includes(kind)?1:2)) throw new HttpError(409,'ANALYSIS_CHUNK_RETRIES_EXHAUSTED','片段恢复预算已用尽，未增加模型调用');
    await c.query("UPDATE reference_analysis_chunks SET status='running',owner_token=$2,attempts=attempts+1,started_at=now(),finished_at=NULL,error_code=NULL WHERE id=$1",[row.id,run.token]);
    return { ...row, attempts:row.attempts+1,reused:false,reconcile:false };
  });
}

export async function finishReferenceChunk(run:Run, id:string, result:unknown, errorCode?:string, unknownExecution=false, inferenceMs=0) {
  await assertReferenceRun(run);
  await withTransaction(async client=>{
  const task=await client.query("SELECT id FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND execution_token=$3 AND status='running' FOR UPDATE",[run.taskId,run.workspaceId,run.token]);
  if(!task.rowCount)throw new HttpError(409,'ANALYSIS_LEASE_LOST');
  const owned=await client.query('SELECT id FROM reference_analysis_runs WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND deadline_at>now() AND lease_until>now() FOR UPDATE',[run.id,run.workspaceId,run.token]);
  if(!owned.rowCount)throw new HttpError(409,'ANALYSIS_LEASE_LOST');
  const saved = await client.query(
    `UPDATE reference_analysis_chunks ch SET status=$5,result=$4::jsonb,error_code=$6,finished_at=now(),inference_ms=inference_ms+$9,
      safe_after=CASE WHEN $7 THEN now()+$8*interval '1 second' ELSE NULL END
     FROM reference_analysis_runs r,generation_tasks t WHERE ch.id=$1 AND ch.run_id=r.id AND r.task_id=t.id
       AND ch.workspace_id=$2 AND r.workspace_id=$2 AND t.workspace_id=$2
       AND ch.owner_token=$3 AND r.owner_token=$3 AND t.execution_token=$3 AND t.status='running' AND ch.status IN ('running','unknown-execution')
       AND r.deadline_at>now() AND r.lease_until>now() RETURNING ch.id`,
    [id,run.workspaceId,run.token,JSON.stringify(result),unknownExecution?'unknown-execution':errorCode?'failed':'succeeded',errorCode??null,unknownExecution,policy.unknownExecutionWaitSeconds,inferenceMs]);
  if (!saved?.rowCount) throw new HttpError(409,'ANALYSIS_LEASE_LOST');
  await client.query('UPDATE reference_analysis_runs SET last_progress_at=now() WHERE id=$1 AND workspace_id=$2 AND owner_token=$3',[run.id,run.workspaceId,run.token]);
  });
}

export async function reconcileReferenceChunk(run:Run,config:SpeechConfig,requestKey:string,duration:number) {
  const deadline=performance.now()+policy.unknownExecutionWaitSeconds*1000;
  let queryFailures=0;
  while(performance.now()<deadline) {
    await assertReferenceRun(run);
    try{
      const saved=await readTranscriptionResult(config,requestKey,duration,{workspaceId:run.workspaceId,taskId:run.taskId});
      if(saved.status==='succeeded')return saved.transcript;
      if(saved.status==='failed')throw new HttpError(409,'ANALYSIS_UPSTREAM_FINISHED_FAILED','已确认上次识别失败，允许按片段预算恢复');
      if(saved.status==='unavailable')throw new HttpError(409,'ANALYSIS_EXECUTION_UNKNOWN','语音服务不支持查询既有请求，已停止重复提交');
      queryFailures=0;
    }catch(error){
      if(error instanceof HttpError)throw error;
      if(++queryFailures>=3)throw new HttpError(409,'ANALYSIS_EXECUTION_UNKNOWN','暂时无法确认上次识别状态，已保留请求标识');
    }
    await sleep(2000);
  }
  throw new HttpError(409,'ANALYSIS_EXECUTION_UNKNOWN','识别状态查询预算已耗尽，未重复提交');
}

export async function collectChunkedTranscript(input: { taskId:string;workspaceId:string;videoId:string;assetId:string;bytes:Buffer;duration:number;config:SpeechConfig;nativeSilenceVersion?:1;boundaryRecoveryVersion?:1;
  onProgress?: (value: { completed:number;total:number;completedSeconds:number;runId:string })=>Promise<void> }) {
  const {config,bytes,duration} = input;
  validateReferenceMedia(duration,bytes.length);
  const binding = transcriptBinding(bytes,input.videoId,input.assetId,duration,config)+':pipeline-3:policy-'+policy.version+(input.nativeSilenceVersion===1?':native-silence-v1':'')+(input.boundaryRecoveryVersion===1?':boundary-recovery-v1':'');
  const run = await beginReferenceRun(input.taskId,input.workspaceId,binding,duration);
  let plans:AudioChunkPlan[]=[];
  const parts: { plan:AudioChunkPlan;transcript:Transcript|null;silent:boolean }[] = [];
  let reused = 0;
  let nativeSurvey:NativeAudioSurvey|null=null;
  const sourceSha256=createHash('sha256').update(bytes).digest('hex');
  await withReferenceAudio(bytes,duration,async (slice,pauses,survey) => {
    if(input.nativeSilenceVersion===1){
      let stored=(await query<{value:unknown}>('SELECT native_audio_survey AS value FROM reference_analysis_runs WHERE id=$1 AND workspace_id=$2',[run.id,run.workspaceId]))!.rows[0].value;
      if(stored===null){
        try{stored={status:'available',survey:await survey()};}catch{stored={status:'unavailable'};}
        await assertReferenceRun(run);
        const saved=await query("UPDATE reference_analysis_runs r SET native_audio_survey=$4::jsonb FROM generation_tasks t WHERE r.id=$1 AND r.workspace_id=$2 AND r.owner_token=$3 AND t.id=r.task_id AND t.workspace_id=r.workspace_id AND t.execution_token=$3 AND t.status='running' AND r.deadline_at>now() AND r.lease_until>now() RETURNING r.id",[run.id,run.workspaceId,run.token,JSON.stringify(stored)]);
        if(!saved?.rowCount)throw new HttpError(409,'ANALYSIS_LEASE_LOST');
      }
      if(!stored||typeof stored!=='object'||!('status'in stored))throw new HttpError(409,'ANALYSIS_CHECKPOINT_INVALID');
      if(stored.status==='available'){
        try{nativeSurvey=validateNativeAudioSurvey('survey'in stored?stored.survey:null,duration,sourceSha256);}catch{throw new HttpError(409,'ANALYSIS_CHECKPOINT_INVALID');}
      }else if(stored.status!=='unavailable')throw new HttpError(409,'ANALYSIS_CHECKPOINT_INVALID');
    }
    const stored=(await query<{plan:AudioChunkPlan[]|null}>('SELECT audio_plan AS plan FROM reference_analysis_runs WHERE id=$1 AND workspace_id=$2',[run.id,run.workspaceId]))?.rows[0]?.plan;
    plans=stored??planReferenceAudio(duration,await pauses());
    await assertReferenceRun(run);
    const saved=await query("UPDATE reference_analysis_runs r SET audio_plan=COALESCE(audio_plan,$4::jsonb) FROM generation_tasks t WHERE r.id=$1 AND r.workspace_id=$2 AND r.owner_token=$3 AND t.id=r.task_id AND t.execution_token=$3 AND t.status='running' AND r.deadline_at>now() AND r.lease_until>now() RETURNING r.audio_plan AS plan",[run.id,run.workspaceId,run.token,JSON.stringify(plans)]);
    if(!saved?.rowCount)throw new HttpError(409,'ANALYSIS_LEASE_LOST');
    plans=saved.rows[0].plan;
    for (const plan of plans) {
      for (let recovery=0;recovery<2;recovery++) {
      const chunk = await claimReferenceChunk(run,plan,'audio',true);
      const requestKey = referenceSpeechRequestKey({workspaceId:run.workspaceId,runId:run.id,chunkId:chunk.id,kind:'audio',attempts:chunk.attempts});
      if (chunk.reused) {
        if (!chunk.result || typeof chunk.result.silent !== 'boolean') throw new HttpError(409,'ANALYSIS_CHECKPOINT_INVALID');
        if (!chunk.result.silent) validateTranscript(chunk.result.transcript,plan.inputEnd-plan.inputStart);
        parts.push({plan,...chunk.result}); reused++;
      } else if(chunk.reconcile) {
        try{
          const transcript=await reconcileReferenceChunk(run,config,requestKey,plan.inputEnd-plan.inputStart);
          const result={transcript,silent:false};
          await finishReferenceChunk(run,chunk.id,result);
          parts.push({plan,...result});reused++;
        }catch(error){
          if(error instanceof HttpError&&error.code==='ANALYSIS_UPSTREAM_FINISHED_FAILED'){
            await finishReferenceChunk(run,chunk.id,null,error.code);
            if(chunk.attempts<2)continue;
          }
          throw error;
        }
      } else {
        let inferenceStarted: number | undefined;
        try {
          const audio = await slice(plan.inputStart,plan.inputEnd);
          const silent = input.nativeSilenceVersion===1?Boolean(nativeSurvey&&nativeRangeSilent(nativeSurvey,plan.inputStart,plan.inputEnd)):isSilentReferenceWav(audio);
          const transcript = silent ? null : await transcribeSpeech(config,audio,plan.inputEnd-plan.inputStart,policy.chunkInferenceTimeoutMs,{
            queueTimeoutMs:policy.chunkQueueTimeoutMs,maxAttempts:1,requestKey,
            onSlotAcquired:async queueMs=>{
              await assertReferenceRun(run); inferenceStarted=performance.now();
              const saved=await query("UPDATE reference_analysis_chunks ch SET queue_ms=queue_ms+$4 FROM reference_analysis_runs r,generation_tasks t WHERE ch.id=$1 AND ch.workspace_id=$2 AND ch.owner_token=$3 AND ch.status='running' AND ch.run_id=r.id AND r.task_id=t.id AND r.owner_token=$3 AND t.execution_token=$3 AND t.status='running' AND r.deadline_at>now() AND r.lease_until>now() RETURNING ch.id",[chunk.id,run.workspaceId,run.token,queueMs]);
              if(!saved?.rowCount)throw new HttpError(409,'ANALYSIS_LEASE_LOST');
            },
          });
          const result = {transcript,silent};
          await finishReferenceChunk(run,chunk.id,result,undefined,false,inferenceStarted===undefined?0:Math.round(performance.now()-inferenceStarted));
          parts.push({plan,...result});
        } catch(error) {
          if (error instanceof HttpError && ['ANALYSIS_LEASE_LOST','GENERATION_EXECUTION_REPLACED','TASK_ENTERPRISE_ACCESS_REVOKED'].includes(error.code)) throw error;
          const code = error && typeof error==='object' && 'code' in error ? String(error.code) : 'ANALYSIS_CHUNK_FAILED';
          const unknown = isSpeechExecutionUnknown(error);
          await finishReferenceChunk(run,chunk.id,null,code,unknown,inferenceStarted===undefined?0:Math.round(performance.now()-inferenceStarted));
          if(unknown){
            try{
              const transcript=await reconcileReferenceChunk(run,config,requestKey,plan.inputEnd-plan.inputStart);
              const result={transcript,silent:false};
              await finishReferenceChunk(run,chunk.id,result);
              parts.push({plan,...result});
            }catch(reconcileError){
              if(reconcileError instanceof HttpError&&reconcileError.code==='ANALYSIS_UPSTREAM_FINISHED_FAILED'){
                await finishReferenceChunk(run,chunk.id,null,reconcileError.code);
                if(chunk.attempts<2)continue;
              }
              throw reconcileError;
            }
          } else {
          if (!unknown && chunk.attempts<2 && ['SPEECH_RESPONSE_INVALID','SPEECH_NO_SPEECH'].includes(code)) continue;
          throw error;
          }
        }
      }
      await input.onProgress?.({ completed:parts.length,total:plans.length,completedSeconds:plan.end,runId:run.id });
      break;
      }
    }
    if(input.boundaryRecoveryVersion===1)for(const part of parts){
      if(part.silent||!part.transcript||!needsBoundaryRecovery(part.plan,part.transcript))continue;
      const fingerprint=boundaryInputFingerprint(part.plan,part.transcript);
      const plan={...part.plan,key:'boundary-'+part.plan.key+'-'+fingerprint};
      const chunk=await claimReferenceChunk(run,plan,'boundary',true);
      const requestKey=referenceSpeechRequestKey({workspaceId:run.workspaceId,runId:run.id,chunkId:chunk.id,kind:'boundary',attempts:chunk.attempts});
      let candidate:Transcript;
      if(chunk.reused)candidate=validateTranscript(chunk.result,plan.inputEnd-plan.inputStart);
      else if(chunk.reconcile){candidate=await reconcileReferenceChunk(run,config,requestKey,plan.inputEnd-plan.inputStart);await finishReferenceChunk(run,chunk.id,candidate);}
      else {
        let submitted=false;
        try{
          const audio=await slice(plan.inputStart,plan.inputEnd);submitted=true;
          candidate=await transcribeSpeech(config,audio,plan.inputEnd-plan.inputStart,policy.chunkInferenceTimeoutMs,{queueTimeoutMs:policy.chunkQueueTimeoutMs,maxAttempts:1,requestKey});
          await finishReferenceChunk(run,chunk.id,candidate);
        }catch(error){
          const code=error&&typeof error==='object'&&'code'in error?String(error.code):'REFERENCE_BOUNDARY_RECOVERY_FAILED';
          const unknown=submitted&&isSpeechExecutionUnknown(error);
          await finishReferenceChunk(run,chunk.id,null,code,unknown);
          if(!unknown)throw error;
          candidate=await reconcileReferenceChunk(run,config,requestKey,plan.inputEnd-plan.inputStart);await finishReferenceChunk(run,chunk.id,candidate);
        }
      }
      if(needsBoundaryRecovery(plan,candidate)||!boundaryCandidateSupported(part.transcript,candidate))throw new HttpError(409,'REFERENCE_AUDIO_BOUNDARY_UNCERTAIN','边界重听未能提供同原句一致的高置信逐词依据，已保留原句并停止该条素材');
      part.transcript=candidate;
    }
  });
  const transcript = mergeReferenceAudio(parts,duration);
  const digitalSilence=input.nativeSilenceVersion===1&&nativeSurvey!==null&&nativeRangeSilent(nativeSurvey,0,duration);
  if (!transcript.segments.length&&!digitalSilence) throw new HttpError(409,'REFERENCE_AUDIO_SILENT','没有可靠的原音或全片数字静音依据，不能推断参考口播');
  return { audioAnalyzed:true,transcript,asrTranscript:transcript,transcriptSource:'asr-chunked',transcriptReviewRequired:true,
    ...(digitalSilence?{noSpeech:true as const,noSpeechReason:'verified-digital-silence',audioSourceSha256:sourceSha256,audioSilenceEvidence:nativeSurvey,transcriptReviewRequired:false,transcriptSource:'verified-digital-silence'}:{}),
    coverageManifest: { version:1,runId:run.id,durationSeconds:duration,mode:'full-audio-processing',observedMotion:false,
      completedSeconds:duration,chunks:plans.map((p,i)=>({...p,silent:parts[i].silent})),processedChunkCount:plans.length,reusedChunkCount:reused } };
}
