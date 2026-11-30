import type { PoolClient } from 'pg';
import { withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { validateOutputRecoveryPolicy } from '../infrastructure/output-recovery-policy.js';
import { assertQualityDispatchAllowed } from '../infrastructure/quality-resilience-dispatch.js';
import { lockOutputTask } from './output-candidate-repository.js';
import type { ChatUsageObservation } from '../infrastructure/ai-providers/chat-usage-observation.js';
import { isChatUsageObservation } from '../infrastructure/ai-providers/chat-usage-observation.js';
import { query } from '../infrastructure/postgres.js';
import { validateQualityResilience } from '../infrastructure/quality-resilience.js';

export async function assertOutputEvidenceDispatch(workspaceId:string,taskId:string,requestKey:string){
  const row=(await query("SELECT r.owner_token,v.deadline_at>now() AS active,t.execution_token FROM output_evidence_recovery_requests r JOIN output_evidence_recovery_runs v ON v.candidate_id=r.candidate_id AND v.workspace_id=r.workspace_id JOIN generation_output_candidates c ON c.id=r.candidate_id AND c.workspace_id=r.workspace_id JOIN generation_tasks t ON t.id=c.task_id AND t.workspace_id=c.workspace_id WHERE r.id=$1 AND r.workspace_id=$2 AND c.task_id=$3 AND r.status='running'",[requestKey,workspaceId,taskId]))?.rows[0];
  if(row&&(!row.active||row.owner_token!==row.execution_token))throw new HttpError(409,'OUTPUT_RECOVERY_DEADLINE_EXCEEDED');
}

type Scope={workspaceId:string;taskId:string;candidateId:string};
async function lock(c:PoolClient,scope:Scope){
  const token=await lockOutputTask(c,scope.workspaceId,scope.taskId);
  const row=(await c.query('SELECT t.input_snapshot,t.started_at,t.timeout_seconds,c.created_at FROM generation_tasks t JOIN generation_output_candidates c ON c.task_id=t.id AND c.workspace_id=t.workspace_id WHERE t.id=$1 AND t.workspace_id=$2 AND c.id=$3 FOR UPDATE OF c',[scope.taskId,scope.workspaceId,scope.candidateId])).rows[0];
  if(!row)throw new HttpError(404,'OUTPUT_CANDIDATE_MISSING');
  validateQualityResilience(row.input_snapshot?.outputQualityPolicy??{});
  const policy=validateOutputRecoveryPolicy(row.input_snapshot?.outputQualityPolicy??{});
  if(!policy)throw new HttpError(409,'OUTPUT_RECOVERY_NOT_AUTHORIZED');
  return {token,row,policy};
}

/** One durable slot per shot; unknown requests consume the task allowance and never POST again. */
export async function claimOutputEvidence(scope:Scope,shotIndex:number,binding:string){
  if(!Number.isSafeInteger(shotIndex)||shotIndex<1||!/^[a-f0-9]{64}$/.test(binding))throw new HttpError(409,'OUTPUT_RECOVERY_INPUT_INVALID');
  const claim=await withTransaction(async c=>{
    const {token,row,policy}=await lock(c,scope);
    const manifest=row.input_snapshot.outputQualityPolicy.qualityRequirements;
    const variant=(await c.query('SELECT variant_index FROM generation_output_candidates WHERE id=$1',[scope.candidateId])).rows[0].variant_index;
    if(!manifest?.variants?.find((v:{variantIndex:number})=>v.variantIndex===variant)?.shots?.some((s:{shotIndex:number})=>s.shotIndex===shotIndex))throw new HttpError(409,'OUTPUT_RECOVERY_INPUT_INVALID');
    await c.query("INSERT INTO output_evidence_recovery_runs(candidate_id,workspace_id,owner_token,deadline_at) VALUES($1,$2,$3,LEAST($4::timestamptz+interval '30 minutes',COALESCE($5::timestamptz+($6*interval '1 second'),$4::timestamptz+interval '30 minutes'))) ON CONFLICT(candidate_id) DO NOTHING",[scope.candidateId,scope.workspaceId,token,row.created_at,row.started_at,row.timeout_seconds]);
    const run=(await c.query('SELECT *,deadline_at>now() AS active FROM output_evidence_recovery_runs WHERE candidate_id=$1 AND workspace_id=$2 FOR UPDATE',[scope.candidateId,scope.workspaceId])).rows[0];
    const old=(await c.query('SELECT * FROM output_evidence_recovery_requests WHERE candidate_id=$1 AND workspace_id=$2 AND shot_index=$3 FOR UPDATE',[scope.candidateId,scope.workspaceId,shotIndex])).rows[0];
    if(old){
      if(old.binding!==binding)throw new HttpError(409,'OUTPUT_RECOVERY_BINDING_CHANGED');
      if(old.status==='succeeded')return {reused:true as const,id:String(old.id),result:old.result,deadlineAt:new Date(run.deadline_at).toISOString()};
      if(old.status==='running'&&old.owner_token!==token)await c.query("UPDATE output_evidence_recovery_requests SET status='unknown-execution',error_code='OUTPUT_RECOVERY_EXECUTION_UNKNOWN',finished_at=now() WHERE id=$1",[old.id]);
      return {blocked:old.status==='failed'?'OUTPUT_RECOVERY_EXHAUSTED':'OUTPUT_RECOVERY_EXECUTION_UNKNOWN'};
    }
    if(!run.active){await c.query("UPDATE output_evidence_recovery_runs SET status='blocked',updated_at=now() WHERE candidate_id=$1",[scope.candidateId]);return {blocked:'OUTPUT_RECOVERY_DEADLINE_EXCEEDED'};}
    if(run.status!=='running')return {blocked:'OUTPUT_RECOVERY_EXHAUSTED'};
    // Supplemental calls require real task cash enrollment, not merely a call-count allowance.
    if(!(await c.query('SELECT 1 FROM fission_spend_task_links WHERE workspace_id=$1 AND task_id=$2',[scope.workspaceId,scope.taskId])).rowCount)return {blocked:'OUTPUT_RECOVERY_CASH_AUTHORIZATION_REQUIRED'};
    const counts=(await c.query("SELECT (SELECT count(*)::int FROM output_evidence_recovery_requests r JOIN generation_output_candidates c ON c.id=r.candidate_id WHERE c.workspace_id=$1 AND c.task_id=$2) AS extra,(SELECT count(*)::int FROM generation_output_reviews r JOIN generation_output_candidates c ON c.id=r.candidate_id WHERE c.workspace_id=$1 AND c.task_id=$2) AS normal",[scope.workspaceId,scope.taskId])).rows[0];
    if(counts.extra>=policy.maxSupplementalCalls||counts.extra+counts.normal>=policy.maxTotalReviewCalls)return {blocked:'OUTPUT_RECOVERY_BUDGET_EXHAUSTED'};
    if((await c.query("SELECT 1 FROM output_evidence_recovery_requests r JOIN generation_output_candidates c ON c.id=r.candidate_id WHERE c.workspace_id=$1 AND c.task_id=$2 AND r.status IN ('running','unknown-execution')",[scope.workspaceId,scope.taskId])).rowCount)return {blocked:'OUTPUT_RECOVERY_EXECUTION_UNKNOWN'};
    await assertQualityDispatchAllowed(scope.workspaceId,scope.taskId,c);
    await c.query('UPDATE output_evidence_recovery_runs SET owner_token=$2,updated_at=now() WHERE candidate_id=$1',[scope.candidateId,token]);
    const inserted=(await c.query("INSERT INTO output_evidence_recovery_requests(candidate_id,workspace_id,shot_index,binding,owner_token,status) VALUES($1,$2,$3,$4,$5,'running') RETURNING id",[scope.candidateId,scope.workspaceId,shotIndex,binding,token])).rows[0];
    return {reused:false as const,id:String(inserted.id),deadlineAt:new Date(run.deadline_at).toISOString(),result:null};
  });
  if('blocked'in claim)throw new HttpError(409,claim.blocked!,'补证额度、费用、期限或执行状态不满足要求，保留候选且未重复付费');
  return claim;
}

export async function finishOutputEvidence(scope:Scope,input:{id:string;status:'succeeded'|'failed'|'unknown-execution';result?:unknown;errorCode?:string;requestId?:string;usage?:ChatUsageObservation;cost?:number;currency?:string}){
  if(input.usage!==undefined&&!isChatUsageObservation(input.usage))throw new HttpError(409,'OUTPUT_REVIEW_USAGE_INVALID');
  if(input.cost!==undefined&&(!Number.isFinite(input.cost)||input.cost<0||!input.currency))throw new HttpError(409,'OUTPUT_REVIEW_COST_INVALID');
  const requestId=input.requestId&&/^[a-zA-Z0-9_:-]{6,128}$/.test(input.requestId)&&!/^sk[-_]/i.test(input.requestId)?input.requestId:null;
  await withTransaction(async c=>{
    const {token}=await lock(c,scope);
    const saved=await c.query("UPDATE output_evidence_recovery_requests SET status=$4,result=$5::jsonb,error_code=$6,provider_request_id=$7,provider_usage=$8::jsonb,cost_amount=$9,cost_currency=$10,finished_at=now() WHERE id=$1 AND candidate_id=$2 AND owner_token=$3 AND status='running' RETURNING id",[input.id,scope.candidateId,token,input.status,JSON.stringify(input.result??null),input.errorCode??null,requestId,JSON.stringify(input.usage??null),input.cost??null,input.currency??null]);
    if(!saved.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
  });
}

export async function releaseUnsubmittedEvidence(scope:Scope,id:string){
  await withTransaction(async c=>{
    const {token}=await lock(c,scope);
    const money=(await c.query("SELECT 1 FROM fission_spend_commitments WHERE request_key=$1 AND status<>'held'",[id])).rowCount;
    if(money)throw new HttpError(409,'OUTPUT_RECOVERY_EXECUTION_UNKNOWN');
    await c.query("DELETE FROM output_evidence_recovery_requests WHERE id=$1 AND candidate_id=$2 AND workspace_id=$3 AND owner_token=$4 AND status='running'",[id,scope.candidateId,scope.workspaceId,token]);
  });
}

export async function closeOutputEvidenceRun(scope:Scope,status:'blocked'|'completed'){
  await withTransaction(async c=>{
    await lock(c,scope);
    await c.query('UPDATE output_evidence_recovery_runs SET status=$3,updated_at=now() WHERE candidate_id=$1 AND workspace_id=$2',[scope.candidateId,scope.workspaceId,status]);
  });
}
