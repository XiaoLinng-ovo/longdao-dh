import { qualityRetryPolicy } from '../infrastructure/quality-resilience.js';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AiProvider,AiGenerateInput,AiGenerateResult } from '../infrastructure/ai-providers/types.js';
import { HttpError } from '../infrastructure/http.js';
import { withTransaction } from '../infrastructure/postgres.js';
import { lockOutputTask } from './output-candidate-repository.js';
import { withFissionSpendRequest } from './fission-chat-spend-dispatch.js';
import { assertQualityDispatchAllowed, qualityDispatchPausedCode } from '../infrastructure/quality-resilience-dispatch.js';

type Stage='concept'|'script'|'audit';
export const creativeRequestLimits:Readonly<Record<Stage,number>>={concept:1,script:qualityRetryPolicy.maxRetries+1,audit:qualityRetryPolicy.maxRetries+1};
export function creativeRequestLimitsFor(parameters: Record<string, unknown>) {
  if (parameters.draftFirstVersion === 1) return { concept: 1, script: 1, audit: 0 };
  // Each of three script candidates may need its own bounded audit-format recovery.
  return parameters.creativeEfficiencyVersion === 1
    ? { ...creativeRequestLimits, audit: creativeRequestLimits.script * creativeRequestLimits.audit }
    : creativeRequestLimits;
}
function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
  return value;
}

/** Journal the actual request before POST. A lost response never grants another POST. */
export function creativeRequestProvider(provider:AiProvider,scope:{workspaceId:string;taskId:string;binding:string;variant:()=>number;stage?:Stage}):AiProvider {
  return {name:provider.name,capabilities:provider.capabilities,generate:async(input:AiGenerateInput):Promise<AiGenerateResult>=>{
    if(input.workspaceId!==scope.workspaceId||input.taskId!==scope.taskId)throw new HttpError(409,'CREATIVE_REQUEST_SCOPE_CHANGED');
    const stage=scope.stage??(input.taskType==='creative-screening'?'concept':'script'),variant=scope.variant();
    const baseHash=createHash('sha256').update(JSON.stringify(canonical({...input,taskId:undefined}))).digest('hex');
    let requestHash=baseHash;
    const claim=await withTransaction(async client=>{
      const token=await lockOutputTask(client,scope.workspaceId,scope.taskId);
      const task=(await client.query('SELECT parameters FROM generation_tasks WHERE workspace_id=$1 AND id=$2',[scope.workspaceId,scope.taskId])).rows[0];
      if(task.parameters?.creativePolicyVersion!==1||!Number.isInteger(variant)||variant<1||variant>Number(task.parameters.count??1))throw new HttpError(409,'CREATIVE_REQUEST_POLICY_INVALID');
      if((await client.query('SELECT 1 FROM generation_creative_requests WHERE workspace_id=$1 AND task_id=$2 AND binding<>$3',[scope.workspaceId,scope.taskId,scope.binding])).rowCount)throw new HttpError(409,'CREATIVE_REQUEST_BINDING_CHANGED');
      const history=(await client.query(`SELECT r.*,EXISTS(SELECT 1 FROM generation_creative_recoveries a WHERE a.request_id=r.id) AS acknowledged
        FROM generation_creative_requests r WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 AND stage=$4 FOR UPDATE`,[scope.workspaceId,scope.taskId,variant,stage])).rows;
      if(history.some(row=>row.binding!==scope.binding))throw new HttpError(409,'CREATIVE_REQUEST_BINDING_CHANGED');
      const rows=history.filter(row=>!row.acknowledged);
      const recoveries=history.length-rows.length;
      if(recoveries)requestHash=createHash('sha256').update(JSON.stringify([baseHash,recoveries])).digest('hex');
      const old=rows.find(row=>row.request_hash===requestHash);
      if(old){
        if(old.status==='succeeded'||old.status==='failed')return {reused:true as const,id:String(old.id),result:old.result as AiGenerateResult};
        if(old.status==='running'&&old.owner_token!==token)await client.query("UPDATE generation_creative_requests SET status='unknown-execution',error_code='CREATIVE_EXECUTION_UNKNOWN',finished_at=now() WHERE id=$1",[old.id]);
        return {blocked:true as const};
      }
      await assertQualityDispatchAllowed(scope.workspaceId,scope.taskId,client);
      // Unknown calls consume budget and block the whole variant, even if a recovery produces a different prompt.
      if((await client.query("SELECT 1 FROM generation_creative_requests r WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 AND status IN ('running','unknown-execution') AND NOT EXISTS(SELECT 1 FROM generation_creative_recoveries a WHERE a.request_id=r.id)",[scope.workspaceId,scope.taskId,variant])).rowCount)return {blocked:true as const};
      if(rows.length>=creativeRequestLimitsFor(task.parameters)[stage])throw new HttpError(409,'CREATIVE_REQUEST_BUDGET_EXHAUSTED',`本版${stage==='audit'?'审核':stage==='script'?'脚本':'创意'}调用达到保护上限，已保留检查点；未继续自动请求以避免重复消耗`);
      const row=(await client.query("INSERT INTO generation_creative_requests(workspace_id,task_id,variant_index,stage,binding,request_hash,status,owner_token) VALUES($1,$2,$3,$4,$5,$6,'running',$7) RETURNING id",[scope.workspaceId,scope.taskId,variant,stage,scope.binding,requestHash,token])).rows[0];
      return {reused:false as const,id:String(row.id),result:null};
    });
    if('blocked' in claim)throw new HttpError(409,'CREATIVE_EXECUTION_UNKNOWN','已有创意请求执行结果未知，已停止重发并保留检查点');
    if(claim.reused){
      if(!claim.result||!['succeeded','failed'].includes(claim.result.status))throw new HttpError(409,'CREATIVE_REQUEST_RECEIPT_INVALID');
      const {costAmountNumber:_amount,costCurrency:_currency,...result}=claim.result;
      return {...result,metadata:{...result.metadata,creativeRequestId:claim.id,creativeRequestReused:true}};
    }
    let result:AiGenerateResult;
    try {result=await withFissionSpendRequest({...scope,requestKey:claim.id,stage,binding:requestHash},()=>provider.generate({...input,parameters:{...input.parameters,creativeRequestJournalVersion:1}}));}
    catch(error){
      await finish('unknown-execution',null,error&&typeof error==='object'&&'code' in error?String(error.code):'CREATIVE_EXECUTION_UNKNOWN');
      throw error;
    }
    // Keep even malformed model output: validation happens after saving the paid response.
    const code=typeof result.metadata?.errorCode==='string'?result.metadata.errorCode:undefined;
    if(code===qualityDispatchPausedCode&&result.metadata?.dispatchState==='not-dispatched'){
      await withTransaction(async client=>{
        const token=await lockOutputTask(client,scope.workspaceId,scope.taskId);
        await client.query("DELETE FROM generation_creative_requests WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND status='running'",[claim.id,scope.workspaceId,token]);
      });
      throw new HttpError(409,qualityDispatchPausedCode);
    }
    const unknown=result.status!=='succeeded'&&(!code||/TIMEOUT|NETWORK|CONNECTION|EMPTY_CONTENT|UNAVAILABLE|RETRYABLE_ERROR/.test(code));
    await finish(unknown?'unknown-execution':result.status,result,code);
    return {...result,metadata:{...result.metadata,creativeRequestId:claim.id}};

    async function finish(status:string,result:AiGenerateResult|null,errorCode?:string){
      await withTransaction(async client=>{
        const token=await lockOutputTask(client,scope.workspaceId,scope.taskId);
        const amount=result?.costAmountNumber,currency=result?.costCurrency;
        const costValid=typeof amount==='number'&&Number.isFinite(amount)&&amount>=0&&typeof currency==='string'&&currency.length>0;
        const saved=await client.query("UPDATE generation_creative_requests SET status=$4,result=$5::jsonb,error_code=$6,provider_request_id=$7,cost_amount=$8,cost_currency=$9,finished_at=now() WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND status='running' RETURNING id",[claim.id,scope.workspaceId,token,status,JSON.stringify(result),errorCode??null,result?.providerRequestId??null,costValid?amount:null,costValid?currency:null]);
        if(!saved.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
      });
    }
  }};
}

export async function copyCreativeRequests(client:PoolClient,workspaceId:string,fromTaskId:string,toTaskId:string){
  const tasks=(await client.query('SELECT id,status,created_by,input_snapshot FROM generation_tasks WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[workspaceId,[fromTaskId,toTaskId]])).rows;
  const from=tasks.find(task=>task.id===fromTaskId),to=tasks.find(task=>task.id===toTaskId);
  if(!from||!to||!['failed','cancelled'].includes(from.status)||to.status!=='queued'||from.created_by!==to.created_by||JSON.stringify(from.input_snapshot)!==JSON.stringify(to.input_snapshot))throw new HttpError(409,'CREATIVE_RETRY_CHANGED');
  await client.query("INSERT INTO generation_creative_requests(workspace_id,task_id,variant_index,stage,binding,request_hash,status,owner_token,result,error_code,provider_request_id,source_request_id,started_at,finished_at) SELECT workspace_id,$3,variant_index,stage,binding,request_hash,CASE WHEN status='running' THEN 'unknown-execution' ELSE status END,owner_token,result- 'costAmountNumber' - 'costCurrency',CASE WHEN status='running' THEN 'CREATIVE_EXECUTION_UNKNOWN' ELSE error_code END,provider_request_id,id,started_at,finished_at FROM generation_creative_requests WHERE workspace_id=$1 AND task_id=$2",[workspaceId,fromTaskId,toTaskId]);
  await client.query(`INSERT INTO generation_creative_recoveries(request_id,acknowledged_by,acknowledged_at)
    SELECT r.id,a.acknowledged_by,a.acknowledged_at FROM generation_creative_requests r
    JOIN generation_creative_recoveries a ON a.request_id=r.source_request_id WHERE r.workspace_id=$1 AND r.task_id=$2`,[workspaceId,toTaskId]);
}
