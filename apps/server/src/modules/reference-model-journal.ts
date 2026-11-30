import type {PoolClient} from 'pg';
import {withTransaction} from '../infrastructure/postgres.js';
import {HttpError} from '../infrastructure/http.js';
import type {AiGenerateResult} from '../infrastructure/ai-providers/types.js';
import {lockOutputTask} from './output-candidate-repository.js';
import {withFissionSpendRequest} from './fission-chat-spend-dispatch.js';

type Scope={workspaceId:string;taskId:string;slot:string;binding:string};
const unknown=()=>new HttpError(409,'REFERENCE_MODEL_EXECUTION_UNKNOWN','画面理解或叙事融合执行结果未知，已保留请求凭据，未重复提交');
const fatal=(error:unknown)=>error instanceof HttpError&&['GENERATION_EXECUTION_REPLACED','TASK_ENTERPRISE_ACCESS_REVOKED','REFERENCE_MODEL_LEASE_LOST'].includes(error.code);
async function lock(client:PoolClient,scope:Scope){
  const token=await lockOutputTask(client,scope.workspaceId,scope.taskId);
  const task=(await client.query('SELECT parameters,task_type FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[scope.taskId,scope.workspaceId])).rows[0];
  if(task.task_type!=='frame-analysis'||task.parameters?.analysisPipelineVersion!==3||task.parameters?.referenceModelJournalVersion!==1)throw new HttpError(409,'REFERENCE_MODEL_POLICY_INVALID');
  if(!(await client.query('SELECT 1 FROM reference_analysis_runs WHERE workspace_id=$1 AND task_id=$2 AND owner_token=$3 AND deadline_at>now() AND lease_until>now() FOR SHARE',[scope.workspaceId,scope.taskId,token])).rowCount)throw new HttpError(409,'REFERENCE_MODEL_LEASE_LOST');
  return token;
}

/** Persist the provider response before interpreting JSON or judging its semantic quality. */
export async function executeReferenceModel(scope:Scope,operation:()=>Promise<AiGenerateResult>):Promise<AiGenerateResult>{
  if(!/^[a-f0-9]{64}$/.test(scope.binding)||!/^visual-(?:[0-9]|1[0-9])$|^narrative-group-[0-4]$|^narrative-global$/.test(scope.slot))throw new HttpError(409,'REFERENCE_MODEL_SLOT_INVALID');
  const claim=await withTransaction(async client=>{
    const token=await lock(client,scope);
    const row=(await client.query('SELECT * FROM reference_model_requests WHERE workspace_id=$1 AND task_id=$2 AND request_slot=$3 FOR UPDATE',[scope.workspaceId,scope.taskId,scope.slot])).rows[0];
    if(row){
      if(row.binding!==scope.binding)throw new HttpError(409,'REFERENCE_MODEL_BINDING_CHANGED','原片、模型或本轮理解输入已变化，未再次调用');
      if(row.status==='succeeded'||row.status==='failed')return {reused:true as const,result:row.result as AiGenerateResult};
    }
    await client.query("UPDATE reference_model_requests SET status='unknown-execution',error_code='REFERENCE_MODEL_EXECUTION_UNKNOWN',finished_at=now() WHERE workspace_id=$1 AND task_id=$2 AND status='running' AND owner_token<>$3",[scope.workspaceId,scope.taskId,token]);
    if((await client.query("SELECT 1 FROM reference_model_requests WHERE workspace_id=$1 AND task_id=$2 AND status IN ('running','unknown-execution')",[scope.workspaceId,scope.taskId])).rowCount)return {blocked:true as const};
    const inserted=(await client.query("INSERT INTO reference_model_requests(workspace_id,task_id,request_slot,binding,status,owner_token) VALUES($1,$2,$3,$4,'running',$5) RETURNING id",[scope.workspaceId,scope.taskId,scope.slot,scope.binding,token])).rows[0];
    return {id:String(inserted.id),token};
  });
  if('blocked'in claim)throw unknown();
  if(claim.reused===true)return claim.result;
  let result:AiGenerateResult;
  try{await withTransaction(client=>lock(client,scope));result=await withFissionSpendRequest({...scope,requestKey:claim.id,stage:scope.slot.startsWith('visual-')?'reference-visual':'reference-narrative'},operation);}
  catch(error){if(fatal(error))throw error;await finish('unknown-execution',null,'REFERENCE_MODEL_EXECUTION_UNKNOWN');throw unknown();}
  const metadata=result.metadata;
  const code=metadata&&typeof metadata.errorCode==='string'?metadata.errorCode:undefined;
  const uncertain=result.status!=='succeeded'&&(!code||/TIMEOUT|NETWORK|CONNECTION|EMPTY_CONTENT|UNAVAILABLE|RETRYABLE_ERROR/.test(code));
  await finish(uncertain?'unknown-execution':result.status==='succeeded'?'succeeded':'failed',result,code);
  if(uncertain)throw unknown();return result;

  async function finish(status:string,result:AiGenerateResult|null,errorCode?:string){
    await withTransaction(async client=>{
      const token=await lock(client,scope);if(token!==claim.token)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
      const amount=result?.costAmountNumber,currency=result?.costCurrency;
      const hasCost=typeof amount==='number'&&Number.isFinite(amount)&&amount>=0&&typeof currency==='string'&&/^[A-Z]{3}$/.test(currency);
      const requestId=result?.providerRequestId;
      const safeId=typeof requestId==='string'&&/^[a-zA-Z0-9_:-]{6,128}$/.test(requestId)&&!/^sk[-_]/i.test(requestId)?requestId:null;
      const saved=await client.query("UPDATE reference_model_requests SET status=$4,result=$5::jsonb,error_code=$6,provider_request_id=$7,cost_amount=$8,cost_currency=$9,finished_at=now() WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND status='running' RETURNING id",[claim.id,scope.workspaceId,token,status,JSON.stringify(result),errorCode??null,safeId,hasCost?amount:null,hasCost?currency:null]);
      if(!saved.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
    });
  }
}
