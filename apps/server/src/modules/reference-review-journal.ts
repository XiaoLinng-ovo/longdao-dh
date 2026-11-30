import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import type { AiGenerateResult } from '../infrastructure/ai-providers/types.js';
import { lockOutputTask } from './output-candidate-repository.js';
import { withFissionSpendRequest } from './fission-chat-spend-dispatch.js';
import {assertFissionLookupCanClaim,withFissionLookupRequest,isFissionLookupNotDispatched} from './fission-lookup-spend-dispatch.js';

type Scope={workspaceId:string;taskId:string;binding:string};
export type ReferenceReviewPhase='initial'|'repaired';
type Stage='lookup'|'model';
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function referenceReviewCanonicalJson(value:unknown):string{
  const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):record(v)?Object.fromEntries(Object.entries(v).filter(([,item])=>item!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)])):v;
  return JSON.stringify(canonical(value));
}
export function referenceReviewFingerprint(value:unknown):string{
  return createHash('sha256').update(referenceReviewCanonicalJson(value)).digest('hex');
}
export function isReferenceReviewFatal(error:unknown){
  return error instanceof HttpError&&(/^(REFERENCE_REVIEW_|REFERENCE_LOOKUP_)/.test(error.code)||['GENERATION_EXECUTION_REPLACED','TASK_ENTERPRISE_ACCESS_REVOKED'].includes(error.code));
}
async function lock(client:PoolClient,scope:Scope){
  const token=await lockOutputTask(client,scope.workspaceId,scope.taskId);
  const task=(await client.query('SELECT task_type,parameters FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[scope.taskId,scope.workspaceId])).rows[0];
  if(task.task_type!=='frame-analysis'||task.parameters?.analysisPipelineVersion!==3||task.parameters?.referenceProofreadJournalVersion!==1)
    throw new HttpError(409,'REFERENCE_REVIEW_POLICY_INVALID');
  const live=await client.query('SELECT 1 FROM reference_analysis_runs WHERE task_id=$1 AND workspace_id=$2 AND owner_token=$3 AND deadline_at>now() AND lease_until>now() FOR SHARE',[scope.taskId,scope.workspaceId,token]);
  if(!live.rowCount)throw new HttpError(409,'REFERENCE_REVIEW_LEASE_LOST');
  return token;
}
const blocked=()=>new HttpError(409,'REFERENCE_REVIEW_EXECUTION_UNKNOWN','文字复核或检索执行结果未知，已保存凭据，未重复提交或启动后续模型');
// A persisted local refusal alone cannot override a money record that crossed dispatch.
const lookupMoneyNotDispatched="NOT EXISTS(SELECT 1 FROM fission_spend_commitments m WHERE m.request_key=q.id AND m.budget_id IN(SELECT l.budget_id FROM fission_spend_task_links l WHERE l.task_id=q.task_id AND l.workspace_id=q.workspace_id) AND (m.status<>'held' OR m.task_id<>q.task_id))";
async function reconcileStaleRequests(client:PoolClient,scope:Scope,token:string){
  await client.query("UPDATE reference_review_requests q SET status='failed',error_code='FISSION_SPEND_LOOKUP_OWNER_INTERRUPTED',result=NULL,finished_at=now() WHERE q.task_id=$1 AND q.workspace_id=$2 AND q.status='running' AND q.owner_token<>$3 AND q.stage='lookup' AND q.lookup_dispatch_state='not-dispatched' AND q.provider_request_id IS NULL AND q.cost_amount IS NULL AND "+lookupMoneyNotDispatched,[scope.taskId,scope.workspaceId,token]);
  await client.query("UPDATE reference_review_requests SET status='unknown-execution',error_code='REFERENCE_REVIEW_EXECUTION_UNKNOWN',finished_at=now() WHERE task_id=$1 AND workspace_id=$2 AND status='running' AND owner_token<>$3",[scope.taskId,scope.workspaceId,token]);
}

export async function openReferenceReviewJournal(scope:Scope){
  if(!/^[a-f0-9]{64}$/.test(scope.binding))throw new HttpError(409,'REFERENCE_REVIEW_BINDING_INVALID');
  const opened=await withTransaction(async client=>{
    const token=await lock(client,scope);
    await client.query('INSERT INTO reference_review_runs(workspace_id,task_id,binding) VALUES($1,$2,$3) ON CONFLICT(task_id) DO NOTHING',[scope.workspaceId,scope.taskId,scope.binding]);
    const run=(await client.query('SELECT binding,observed_at FROM reference_review_runs WHERE task_id=$1 AND workspace_id=$2 FOR UPDATE',[scope.taskId,scope.workspaceId])).rows[0];
    if(run?.binding!==scope.binding)throw new HttpError(409,'REFERENCE_REVIEW_BINDING_CHANGED','原片或文字核查/检索配置已变化，保留旧结果且未追加请求');
    await reconcileStaleRequests(client,scope,token);
    const pending=await client.query("SELECT 1 FROM reference_review_requests WHERE task_id=$1 AND workspace_id=$2 AND status IN ('running','unknown-execution')",[scope.taskId,scope.workspaceId]);
    return {blocked:!!pending.rowCount,observedAt:new Date(run.observed_at)};
  });
  if(opened.blocked)throw blocked();
  return {now:()=>new Date(opened.observedAt),execute};

  async function execute<T>(phase:ReferenceReviewPhase,stage:Stage,inputBinding:string,operation:()=>Promise<T>):Promise<{result:T;reused:boolean}>{
    if(!['initial','repaired'].includes(phase)||!['lookup','model'].includes(stage)||!/^[a-f0-9]{64}$/.test(inputBinding))throw new HttpError(409,'REFERENCE_REVIEW_POLICY_INVALID');
    const claim=await withTransaction(async client=>{
      const token=await lock(client,scope);
      const run=(await client.query('SELECT binding FROM reference_review_runs WHERE task_id=$1 AND workspace_id=$2 FOR UPDATE',[scope.taskId,scope.workspaceId])).rows[0];
      if(run?.binding!==scope.binding)throw new HttpError(409,'REFERENCE_REVIEW_BINDING_CHANGED');
      if((await client.query('SELECT 1 FROM reference_review_requests WHERE task_id=$1 AND workspace_id=$2 AND phase=$3 AND input_binding<>$4',[scope.taskId,scope.workspaceId,phase,inputBinding])).rowCount)
        throw new HttpError(409,'REFERENCE_REVIEW_INPUT_CHANGED','本轮口播或上下文已变化，未换提示词重复调用');
      await reconcileStaleRequests(client,scope,token);
      if((await client.query("SELECT 1 FROM reference_review_requests WHERE task_id=$1 AND workspace_id=$2 AND status IN ('running','unknown-execution')",[scope.taskId,scope.workspaceId])).rowCount)return {blocked:true as const};
      const old=(await client.query('SELECT id,status,result,lookup_dispatch_state,lookup_recovery_count FROM reference_review_requests WHERE task_id=$1 AND workspace_id=$2 AND phase=$3 AND stage=$4',[scope.taskId,scope.workspaceId,phase,stage])).rows[0];
      if(old&&stage==='lookup'&&old.status==='failed'&&old.result===null&&old.lookup_dispatch_state==='not-dispatched'){
        if(old.lookup_recovery_count>=2)throw new HttpError(409,'REFERENCE_LOOKUP_RECOVERY_EXHAUSTED','本条检索未派发恢复次数已耗尽，未追加检索');
        if(!await assertFissionLookupCanClaim(scope,client))throw new HttpError(409,'REFERENCE_LOOKUP_RECOVERY_BUDGET_CHANGED');
        const retry=await client.query("UPDATE reference_review_requests q SET status='running',owner_token=$2,error_code=NULL,started_at=now(),finished_at=NULL,lookup_recovery_count=lookup_recovery_count+1 WHERE q.id=$1 AND q.provider_request_id IS NULL AND q.cost_amount IS NULL AND "+lookupMoneyNotDispatched+' RETURNING id',[old.id,token]);
        if(!retry.rowCount)throw blocked();
        return {reused:false as const,id:String(old.id),result:null};
      }
      if(old)return {reused:true as const,id:String(old.id),result:old.result as T};
      if(phase==='repaired'&&!(await client.query("SELECT 1 FROM reference_review_requests WHERE task_id=$1 AND workspace_id=$2 AND phase='initial' AND stage='model' AND status='succeeded'",[scope.taskId,scope.workspaceId])).rowCount)
        throw new HttpError(409,'REFERENCE_REVIEW_ORDER_INVALID');
      const budgetedLookup=stage==='lookup'&&await assertFissionLookupCanClaim(scope,client);
      const row=(await client.query("INSERT INTO reference_review_requests(workspace_id,task_id,phase,stage,input_binding,status,owner_token,lookup_dispatch_state) VALUES($1,$2,$3,$4,$5,'running',$6,$7) RETURNING id",[scope.workspaceId,scope.taskId,phase,stage,inputBinding,token,budgetedLookup?'not-dispatched':null])).rows[0];
      return {reused:false as const,id:String(row.id),result:null};
    });
    if('blocked'in claim)throw blocked();
    if(claim.reused)return {result:claim.result,reused:true};
    let result:T;
    try{
      await withTransaction(client=>lock(client,scope));
      result=stage==='model'?await withFissionSpendRequest({...scope,requestKey:claim.id,stage:'reference-review',binding:inputBinding},operation):await withFissionLookupRequest({...scope,requestKey:claim.id,binding:inputBinding},operation);
    }catch(error){
      if(stage==='lookup'&&isFissionLookupNotDispatched(error)){
        const saved=await withTransaction(async client=>{
          const token=await lock(client,scope);
          return (await client.query("UPDATE reference_review_requests q SET status='failed',result=NULL,error_code=$4,finished_at=now() WHERE q.id=$1 AND q.workspace_id=$2 AND q.owner_token=$3 AND q.status='running' AND q.lookup_dispatch_state='not-dispatched' AND q.provider_request_id IS NULL AND q.cost_amount IS NULL AND "+lookupMoneyNotDispatched+' RETURNING id',[claim.id,scope.workspaceId,token,error.code])).rowCount;
        });
        if(saved){
          if(error.code==='FISSION_SPEND_LOOKUP_DISPATCH_FAILED')return execute(phase,stage,inputBinding,operation);
          throw new HttpError(409,'REFERENCE_LOOKUP_NOT_DISPATCHED','检索尚未派发，已保留相同请求身份，未追加后续付费模型');
        }
      }
      if(isReferenceReviewFatal(error)){
        if(error instanceof HttpError&&error.code==='REFERENCE_LOOKUP_EXECUTION_UNKNOWN')await finish('unknown-execution',null,error.code);
        throw error;
      }
      await finish('unknown-execution',null,'REFERENCE_REVIEW_EXECUTION_UNKNOWN');throw blocked();
    }
    const value=record(result)?result:null,code=record(value?.metadata)&&typeof value.metadata.errorCode==='string'?value.metadata.errorCode:undefined;
    const unknown=stage==='model'&&value?.status!=='succeeded'&&(!code||/TIMEOUT|NETWORK|CONNECTION|EMPTY_CONTENT|UNAVAILABLE|RETRYABLE_ERROR/.test(code));
    const status=unknown?'unknown-execution':value?.status==='failed'?'failed':'succeeded';
    await finish(status,result,code);
    if(unknown)throw blocked();
    return {result,reused:false};

    async function finish(status:string,result:unknown,errorCode?:string){
      await withTransaction(async client=>{
        const token=await lock(client,scope),response=stage==='model'&&record(result)?result as unknown as AiGenerateResult:null;
        const amount=response?.costAmountNumber,currency=response?.costCurrency;
        const costValid=typeof amount==='number'&&Number.isFinite(amount)&&amount>=0&&typeof currency==='string'&&/^[A-Z]{3}$/.test(currency);
        const requestId=typeof response?.providerRequestId==='string'&&/^[a-zA-Z0-9_:-]{6,128}$/.test(response.providerRequestId)&&!/^sk[-_]/i.test(response.providerRequestId)?response.providerRequestId:null;
        const saved=await client.query("UPDATE reference_review_requests SET status=$4,result=$5::jsonb,error_code=$6,provider_request_id=$7,cost_amount=$8,cost_currency=$9,finished_at=now() WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND status='running' RETURNING id",[claim.id,scope.workspaceId,token,status,JSON.stringify(result),errorCode??null,requestId,costValid?amount:null,costValid?currency:null]);
        if(!saved.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
      });
    }
  }
}
