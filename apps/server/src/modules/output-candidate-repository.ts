import { createHash,randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query,withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { generationExecutionToken } from '../infrastructure/generation-execution.js';
import { assertCurrentTaskAccess } from '../infrastructure/task-access-context.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import type { OriginalRendered } from '../infrastructure/original-renderer.js';
import { isChatUsageObservation, type ChatUsageObservation } from '../infrastructure/ai-providers/chat-usage-observation.js';
import { validateQualityResilience, buildQualityRequirements } from '../infrastructure/quality-resilience.js';
import { isRecordLike } from '../workers/generation-output.js';
import { isDeepStrictEqual } from 'node:util';
import { validateOutputRecoveryPolicy } from '../infrastructure/output-recovery-policy.js';

type Candidate={id:string;assetId:string;binding:string;mediaSha256:string;media:Omit<OriginalRendered,'buffer'|'poster'>;screening:unknown;decision:string;report:unknown};
export async function lockOutputTask(client:PoolClient,workspaceId:string,taskId:string) {
  await assertCurrentTaskAccess();
  const token=generationExecutionToken();
  if(!token||!(await client.query("SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3 FOR UPDATE",[taskId,workspaceId,token])).rowCount)
    throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
  return token;
}

export async function readCandidateDecisionContract(workspaceId:string,taskId:string,candidateId:string,timeline:OriginalRendered['timeline']) {
  return withTransaction(async client=>{
    await lockOutputTask(client,workspaceId,taskId);
    const row=(await client.query('SELECT t.input_snapshot,c.variant_index FROM generation_tasks t JOIN generation_output_candidates c ON c.task_id=t.id AND c.workspace_id=t.workspace_id WHERE t.workspace_id=$1 AND t.id=$2 AND c.id=$3',
      [workspaceId,taskId,candidateId])).rows[0];
    if(!row)throw new HttpError(404,'OUTPUT_CANDIDATE_MISSING');
    const policy=isRecordLike(row.input_snapshot)?row.input_snapshot.outputQualityPolicy:undefined;
    if(!isRecordLike(policy))throw new HttpError(409,'OUTPUT_REVIEW_POLICY_INVALID');
    const resilience=validateQualityResilience(policy);
    if(!resilience)return undefined;
    const requirements=resilience.qualityRequirements.variants.find(variant=>variant.variantIndex===row.variant_index)?.shots;
    if(!requirements||!isDeepStrictEqual(requirements,buildQualityRequirements([{shots:timeline}]).variants[0].shots))
      throw new HttpError(409,'QUALITY_REQUIREMENTS_INVALID');
    return {resilience,requirements,recovery:validateOutputRecoveryPolicy(policy)};
  });
}
export async function readOutputCandidate(workspaceId:string,taskId:string,variantIndex:number,binding:string) {
  await assertCurrentTaskAccess();
  const row=(await query<Candidate&{bucket:string;objectKey:string;assetStatus:string;deletedAt:unknown}>(
    'SELECT c.id,c.asset_id AS "assetId",c.binding,c.media_sha256 AS "mediaSha256",c.media,c.screening,c.decision,c.report,a.bucket,a.object_key AS "objectKey",a.status AS "assetStatus",a.deleted_at AS "deletedAt" FROM generation_output_candidates c JOIN assets a ON a.id=c.asset_id AND a.workspace_id=c.workspace_id WHERE c.workspace_id=$1 AND c.task_id=$2 AND c.variant_index=$3',
    [workspaceId,taskId,variantIndex]))?.rows[0];
  if(!row)return null;
  if(row.assetStatus!=='ready'||row.deletedAt)throw new HttpError(409,'OUTPUT_CANDIDATE_UNAVAILABLE','既有候选已不可用，未自动重新生成');
  if(row.binding!==binding)throw new HttpError(409,'OUTPUT_CANDIDATE_BINDING_CHANGED','候选成片与原分镜或复核配置不一致，未重新生成已付费镜头');
  const buffer=await getObjectStorage().readObject(row.bucket,row.objectKey,300*1024*1024);
  if(createHash('sha256').update(buffer).digest('hex')!==row.mediaSha256)throw new HttpError(409,'OUTPUT_CANDIDATE_CORRUPTED','候选成片内容变化，已停止交付');
  if(!row.media||row.media.byteSize!==buffer.length||row.media.mimeType!=='video/mp4'||!Array.isArray(row.media.timeline)||!row.media.timeline.length||
    !Number.isFinite(row.media.durationSeconds)||row.media.durationSeconds<=0||!Number.isSafeInteger(row.media.width)||row.media.width<=0||!Number.isSafeInteger(row.media.height)||row.media.height<=0)
    throw new HttpError(409,'OUTPUT_CANDIDATE_METADATA_INVALID');
  return {candidate:row,media:{...row.media,buffer} as OriginalRendered};
}
export async function storeOutputCandidate(workspaceId:string,taskId:string,variantIndex:number,binding:string,media:OriginalRendered) {
  const existing=await readOutputCandidate(workspaceId,taskId,variantIndex,binding);if(existing)return existing;
  await withTransaction(client=>lockOutputTask(client,workspaceId,taskId));
  const sha=createHash('sha256').update(media.buffer).digest('hex'),id=randomUUID(),assetId=randomUUID();
  const storage=getObjectStorage(),key=workspaceId+'/output-candidates/'+taskId+'/'+variantIndex+'-'+id+'.mp4';
  const uploaded=await storage.putObject({objectKey:key,body:media.buffer,mimeType:'video/mp4'});
  let committed=false;
  try {
  const receipt=await storage.inspectObject(uploaded.bucket,key);
  if(receipt?.byteSize!==media.buffer.length)throw new HttpError(503,'OUTPUT_CANDIDATE_WRITE_INCOMPLETE');
  const {buffer:_buffer,poster:_poster,...metadata}=media;
  await withTransaction(async client=>{
    await lockOutputTask(client,workspaceId,taskId);
    const winner=await client.query('SELECT id FROM generation_output_candidates WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3',[workspaceId,taskId,variantIndex]);
    if(winner.rowCount)return;
    await client.query("INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,width,height,duration_seconds,status,metadata) VALUES($1,$2,$3,$4,$5,'video','video/mp4',$6,$7,$8,$9,'ready',$10::jsonb)",
      [assetId,workspaceId,storage.storageProvider,uploaded.bucket,key,media.buffer.length,media.width,media.height,media.durationSeconds,
        JSON.stringify({kind:'generation-output-candidate',artifactRole:'candidate',generationTaskId:taskId,variantIndex,outputQualityPolicyVersion:1,sourceSha256:sha})]);
    await client.query('INSERT INTO generation_output_candidates(id,workspace_id,task_id,variant_index,asset_id,binding,media_sha256,media) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)',[id,workspaceId,taskId,variantIndex,assetId,binding,sha,JSON.stringify(metadata)]);
  });
  committed=true;
  const saved=await readOutputCandidate(workspaceId,taskId,variantIndex,binding);
  if(saved&&saved.candidate.assetId!==assetId)await storage.deleteObject(uploaded.bucket,key);
  if(!saved)throw new HttpError(409,'OUTPUT_CANDIDATE_MISSING');return saved;
  }catch(error) {
    // Only an unreferenced, newly uploaded object may be removed on failure.
    if(!committed) {
      const referenced=(await query('SELECT 1 FROM assets WHERE workspace_id=$1 AND bucket=$2 AND object_key=$3',[workspaceId,uploaded.bucket,key]))?.rowCount;
      if(!referenced)await storage.deleteObject(uploaded.bucket,key).catch(()=>undefined);
    }
    throw error;
  }
}

export async function claimOutputReview(workspaceId:string,taskId:string,candidateId:string,groupIndex:number,binding:string) {
  if(!Number.isInteger(groupIndex)||groupIndex<0||groupIndex>14)throw new HttpError(409,'OUTPUT_REVIEW_BUDGET_INVALID');
  const result=await withTransaction(async client=>{
    const token=await lockOutputTask(client,workspaceId,taskId);
    if(!(await client.query('SELECT 1 FROM generation_output_candidates WHERE id=$1 AND workspace_id=$2 AND task_id=$3 FOR UPDATE',[candidateId,workspaceId,taskId])).rowCount)throw new HttpError(404,'OUTPUT_CANDIDATE_MISSING');
    const row=(await client.query('SELECT * FROM generation_output_reviews WHERE workspace_id=$1 AND candidate_id=$2 AND group_index=$3 FOR UPDATE',[workspaceId,candidateId,groupIndex])).rows[0];
    if(row) {
      if(row.binding!==binding)throw new HttpError(409,'OUTPUT_REVIEW_BINDING_CHANGED');
      if(row.status==='succeeded')return {reused:true as const,id:String(row.id),result:row.result};
      if(row.status==='running'||row.status==='unknown-execution') {
        if(row.owner_token!==token)await client.query("UPDATE generation_output_reviews SET status='unknown-execution',error_code='OUTPUT_REVIEW_EXECUTION_UNKNOWN' WHERE id=$1",[row.id]);
        return {blocked:true as const};
      }
      throw new HttpError(409,'OUTPUT_REVIEW_FAILED','该候选的复核预算已用尽，未自动追加模型调用');
    }
      await assertQualityDispatchAllowed(workspaceId,taskId,client);
    const budget=(await client.query("SELECT input_snapshot->'outputQualityPolicy'->>'maxReviewCalls' AS calls FROM generation_tasks WHERE workspace_id=$1 AND id=$2",[workspaceId,taskId])).rows[0]?.calls;
    const maxCalls=Number(budget);
    const used=(await client.query('SELECT count(*)::int AS n FROM generation_output_reviews r JOIN generation_output_candidates c ON c.id=r.candidate_id AND c.workspace_id=r.workspace_id WHERE c.workspace_id=$1 AND c.task_id=$2',[workspaceId,taskId])).rows[0].n;
    if(!Number.isInteger(maxCalls)||maxCalls<1||maxCalls>15||used>=maxCalls)throw new HttpError(409,'OUTPUT_REVIEW_BUDGET_EXHAUSTED');
    const inserted=await client.query("INSERT INTO generation_output_reviews(workspace_id,candidate_id,group_index,binding,status,owner_token) VALUES($1,$2,$3,$4,'running',$5) RETURNING id",[workspaceId,candidateId,groupIndex,binding,token]);
    return {reused:false as const,id:String(inserted.rows[0].id),result:null};
  });
  if('blocked' in result)throw new HttpError(409,'OUTPUT_REVIEW_EXECUTION_UNKNOWN','上次成片复核执行结果未知，已保留候选，未再次请求或重新生成视频');
  return result;
}
export async function finishOutputReview(input:{workspaceId:string;taskId:string;id:string;status:'succeeded'|'failed'|'unknown-execution';result?:unknown;errorCode?:string;requestId?:string;cost?:number;currency?:string;usageObservation?:ChatUsageObservation}) {
  if(input.usageObservation!==undefined&&!isChatUsageObservation(input.usageObservation))throw new HttpError(409,'OUTPUT_REVIEW_USAGE_INVALID');
  await withTransaction(async client=>{
    const token=await lockOutputTask(client,input.workspaceId,input.taskId);
    const saved=await client.query('UPDATE generation_output_reviews SET status=$4,result=$5::jsonb,error_code=$6,provider_request_id=$7,cost_amount=$8,cost_currency=$9,provider_usage=$10::jsonb,finished_at=now() WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND status=\'running\' RETURNING id',
      [input.id,input.workspaceId,token,input.status,JSON.stringify(input.result??null),input.errorCode??null,input.requestId??null,input.cost??null,input.currency??null,input.usageObservation?JSON.stringify(input.usageObservation):null]);
    if(!saved.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
  });
}
export async function releaseUnsubmittedOutputReview(workspaceId:string,taskId:string,id:string) {
  await withTransaction(async client=>{
    const token=await lockOutputTask(client,workspaceId,taskId);
    await client.query("DELETE FROM generation_output_reviews WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND status='running'",[id,workspaceId,token]);
  });
}
export async function decideOutputCandidate(input:{workspaceId:string;taskId:string;candidateId:string;screening:unknown;decision:'qualified'|'qualified-with-warnings'|'insufficient';report:unknown}) {
  await withTransaction(async client=>{
    await lockOutputTask(client,input.workspaceId,input.taskId);
    const result=await client.query('UPDATE generation_output_candidates SET screening=$4::jsonb,decision=$5,report=$6::jsonb,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND task_id=$3 RETURNING id',
      [input.candidateId,input.workspaceId,input.taskId,JSON.stringify(input.screening),input.decision,JSON.stringify(input.report)]);
    if(!result.rowCount)throw new HttpError(404,'OUTPUT_CANDIDATE_MISSING');
  });
}

/** Copy paid evidence, not permission to issue another request. Called in a confirmed retry transaction. */
export async function copyOutputCandidates(client:PoolClient,workspaceId:string,fromTaskId:string,toTaskId:string) {
  const tasks=(await client.query('SELECT id,status,created_by,input_snapshot FROM generation_tasks WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[workspaceId,[fromTaskId,toTaskId]])).rows;
  const from=tasks.find(task=>task.id===fromTaskId),to=tasks.find(task=>task.id===toTaskId);
  if(!from||!to||!['failed','cancelled'].includes(from.status)||to.status!=='queued'||from.created_by!==to.created_by||JSON.stringify(from.input_snapshot)!==JSON.stringify(to.input_snapshot))
    throw new HttpError(409,'OUTPUT_CANDIDATE_RETRY_CHANGED');
  await client.query("INSERT INTO output_local_audio_repairs(workspace_id,task_id,variant_index,binding,source_sha256,owner_token,deadline_at,status,source_asset_id,repaired_asset_id,receipt,error_code,source_repair_id) SELECT workspace_id,$3,variant_index,binding,source_sha256,owner_token,deadline_at,CASE WHEN status='running' THEN 'failed' ELSE status END,source_asset_id,repaired_asset_id,receipt,CASE WHEN status='running' THEN 'OUTPUT_AUDIO_REPAIR_INTERRUPTED' ELSE error_code END,COALESCE(source_repair_id,id) FROM output_local_audio_repairs WHERE workspace_id=$1 AND task_id=$2",[workspaceId,fromTaskId,toTaskId]);
  const candidates=(await client.query('SELECT * FROM generation_output_candidates WHERE workspace_id=$1 AND task_id=$2 ORDER BY variant_index FOR UPDATE',[workspaceId,fromTaskId])).rows;
  for(const candidate of candidates) {
    const copied=(await client.query('INSERT INTO generation_output_candidates(workspace_id,task_id,variant_index,asset_id,binding,media_sha256,media,source_candidate_id) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8) ON CONFLICT(task_id,variant_index) DO NOTHING RETURNING id',
      [workspaceId,toTaskId,candidate.variant_index,candidate.asset_id,candidate.binding,candidate.media_sha256,JSON.stringify(candidate.media),candidate.id])).rows[0];
    if(!copied)throw new HttpError(409,'OUTPUT_CANDIDATE_RETRY_EXISTS');
    await client.query("INSERT INTO generation_output_reviews(workspace_id,candidate_id,group_index,binding,status,owner_token,result,error_code,provider_request_id,source_review_id,started_at,finished_at,provider_usage) SELECT workspace_id,$3,group_index,binding,CASE WHEN status='running' THEN 'unknown-execution' ELSE status END,owner_token,result,CASE WHEN status='running' THEN 'OUTPUT_REVIEW_EXECUTION_UNKNOWN' ELSE error_code END,provider_request_id,id,started_at,finished_at,provider_usage FROM generation_output_reviews WHERE workspace_id=$1 AND candidate_id=$2",
      [workspaceId,candidate.id,copied.id]);
    await client.query('INSERT INTO output_evidence_recovery_runs(candidate_id,workspace_id,owner_token,deadline_at,status,updated_at) SELECT $3,workspace_id,owner_token,deadline_at,status,updated_at FROM output_evidence_recovery_runs WHERE workspace_id=$1 AND candidate_id=$2',[workspaceId,candidate.id,copied.id]);
    await client.query("INSERT INTO output_evidence_recovery_requests(candidate_id,workspace_id,shot_index,binding,owner_token,status,result,error_code,provider_request_id,provider_usage,source_request_id,started_at,finished_at) SELECT $3,workspace_id,shot_index,binding,owner_token,CASE WHEN status='running' THEN 'unknown-execution' ELSE status END,result,CASE WHEN status='running' THEN 'OUTPUT_RECOVERY_EXECUTION_UNKNOWN' ELSE error_code END,provider_request_id,provider_usage,COALESCE(source_request_id,id),started_at,finished_at FROM output_evidence_recovery_requests WHERE workspace_id=$1 AND candidate_id=$2",[workspaceId,candidate.id,copied.id]);
  }
}
import { assertQualityDispatchAllowed } from '../infrastructure/quality-resilience-dispatch.js';
