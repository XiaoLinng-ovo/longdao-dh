import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { assertQualityDispatchAllowed, qualityDispatchPausedCode } from '../infrastructure/quality-resilience-dispatch.js';
import { assertOutputEvidenceDispatch } from './output-evidence-recovery.js';
import type { AiCapability, PlatformCapabilityConfig } from '../infrastructure/ai-providers/platform-config.js';
import type { AiGenerateInput, AiGenerateResult } from '../infrastructure/ai-providers/types.js';
import { spendAmount, spendAmountText } from '../infrastructure/fission-spend-money.js';
import { reserveFissionSpend, startFissionSpendDispatch, identifyFissionSpendRequest, markFissionSpendUnknown } from './fission-spend-commitments.js';

type Stage='reference-review'|'reference-visual'|'reference-narrative'|'concept'|'script'|'audit'|'output-review'|'video';
type RequestScope={workspaceId:string;taskId:string;requestKey:string;stage:Stage;binding:string};
const requests=new AsyncLocalStorage<RequestScope>();
const pairs:Record<Stage,AiCapability>={'reference-review':'transcript_proofread','reference-visual':'video_analysis','reference-narrative':'video_analysis',concept:'storyboard',script:'storyboard',audit:'storyboard','output-review':'video_analysis',video:'video_generation'};
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function fail(code:string):never {throw new HttpError(409,code,'金额授权不满足当前模型请求，未提交供应商');}

/** Runtime-only identity. Serialized task/model parameters cannot impersonate a journal receipt. */
export function withFissionSpendRequest<T>(scope:RequestScope,operation:()=>Promise<T>):Promise<T> {
  if(!digest(scope.binding)||!Object.hasOwn(pairs,scope.stage)||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(scope.requestKey))fail('FISSION_SPEND_DISPATCH_SCOPE_INVALID');
  return requests.run(scope,operation);
}

/** Internal explicit declaration only; does not attest supplier ceiling, invoice or evidence authenticity. */
type StageAuthorization={workspaceId:string;taskId:string;actorId:string;stage:Stage;capability:AiCapability;
  sourceConfigId:string;sourceRevision:number;bindingRevision:number;enterpriseRevision:number;maxRequestAmount:string;
  costBasisSha256:string;supplierAccountSha256:string;validUntil:string;videoMaxClipSeconds?:number;videoQuoteNoChargeSha256?:string};
export async function authorizeFissionChatSpend(input:Omit<StageAuthorization,'stage'|'videoMaxClipSeconds'|'videoQuoteNoChargeSha256'>&{stage:Exclude<Stage,'video'>}) {
  if((input.stage as Stage)==='video')fail('FISSION_SPEND_STAGE_AUTHORIZATION_INVALID');
  return authorizeStage(input);
}
export async function authorizeFissionVideoSpend(input:Omit<StageAuthorization,'stage'|'capability'|'videoMaxClipSeconds'|'videoQuoteNoChargeSha256'>&{videoMaxClipSeconds:number;videoQuoteNoChargeSha256:string}) {
  return authorizeStage({...input,stage:'video',capability:'video_generation'});
}
async function authorizeStage(input:StageAuthorization) {
  const amount=spendAmountText(spendAmount(input.maxRequestAmount));
  if(!Object.hasOwn(pairs,input.stage)||pairs[input.stage]!==input.capability||!digest(input.costBasisSha256)||!digest(input.supplierAccountSha256)
    ||!Number.isFinite(Date.parse(input.validUntil))||Date.parse(input.validUntil)<=Date.now())fail('FISSION_SPEND_STAGE_AUTHORIZATION_INVALID');
  if(input.stage==='video'&&(!Number.isInteger(input.videoMaxClipSeconds)||input.videoMaxClipSeconds!<4||input.videoMaxClipSeconds!>60||!digest(input.videoQuoteNoChargeSha256)))fail('FISSION_SPEND_STAGE_AUTHORIZATION_INVALID');
  const validUntil=new Date(input.validUntil).toISOString();
  return withTransaction(async c=>{
    const actor=(await c.query("SELECT w.organization_id FROM workspaces w JOIN organizations o ON o.id=w.organization_id AND o.status='active' JOIN memberships m ON m.workspace_id=w.id AND m.user_id=$2 AND m.status='active' JOIN users u ON u.id=m.user_id AND u.lifecycle_status='active' AND NOT EXISTS(SELECT 1 FROM user_access_policies p WHERE p.user_id=u.id AND (p.status<>'active' OR NOT p.can_use_platform)) WHERE w.id=$1 AND (m.role='tenant_admin' OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id)) FOR SHARE OF w,o,m,u",[input.workspaceId,input.actorId])).rows[0];
    if(!actor)throw new HttpError(403,'FISSION_SPEND_ADMIN_REQUIRED');
    const budget=(await c.query('SELECT l.budget_id,a.currency FROM fission_spend_task_links l JOIN fission_spend_budgets b ON b.id=l.budget_id AND b.workspace_id=l.workspace_id JOIN fission_spend_accounts a ON a.id=b.account_id AND a.organization_id=$3 WHERE l.workspace_id=$1 AND l.task_id=$2',[input.workspaceId,input.taskId,actor.organization_id])).rows[0];
    if(!budget)fail('FISSION_SPEND_BUDGET_REQUIRED');
    const selected=await c.query("SELECT 1 FROM enterprise_ai_configs c JOIN enterprise_ai_settings s ON s.organization_id=c.organization_id AND s.enabled AND s.revision=$6 JOIN enterprise_ai_bindings b ON b.organization_id=c.organization_id AND b.config_id=c.id AND b.capability=$3 AND b.revision=$5 WHERE c.organization_id=$1 AND c.id=$2 AND c.runtime_revision=$4 AND c.enabled AND c.deleted_at IS NULL AND c.secret IS NOT NULL FOR SHARE OF c,s,b",[actor.organization_id,input.sourceConfigId,input.capability,input.sourceRevision,input.bindingRevision,input.enterpriseRevision]);
    if(!selected.rowCount)fail('FISSION_SPEND_STAGE_SOURCE_CHANGED');
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['fission-chat-spend:'+budget.budget_id+':'+input.stage+':'+input.capability]);
    const existing=(await c.query('SELECT * FROM fission_chat_spend_authorizations WHERE budget_id=$1 AND stage=$2 AND capability=$3',[budget.budget_id,input.stage,input.capability])).rows[0];
    if(existing){
      if(existing.source_config_id!==input.sourceConfigId||existing.source_revision!==input.sourceRevision||existing.binding_revision!==input.bindingRevision
        ||existing.enterprise_revision!==input.enterpriseRevision||spendAmount(existing.max_request_amount)!==spendAmount(amount)
        ||existing.cost_basis_sha256!==input.costBasisSha256||existing.supplier_account_sha256!==input.supplierAccountSha256
        ||new Date(existing.valid_until).toISOString()!==validUntil
        ||existing.video_max_clip_seconds!==(input.videoMaxClipSeconds??null)||existing.video_quote_no_charge_sha256!==(input.videoQuoteNoChargeSha256??null))fail('FISSION_SPEND_STAGE_AUTHORIZATION_CHANGED');
      return {id:String(existing.id),reused:true};
    }
    const row=(await c.query('INSERT INTO fission_chat_spend_authorizations(budget_id,workspace_id,stage,capability,source_config_id,source_revision,binding_revision,enterprise_revision,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by,video_max_clip_seconds,video_quote_no_charge_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id',[budget.budget_id,input.workspaceId,input.stage,input.capability,input.sourceConfigId,input.sourceRevision,input.bindingRevision,input.enterpriseRevision,amount,input.costBasisSha256,input.supplierAccountSha256,validUntil,input.actorId,input.videoMaxClipSeconds??null,input.videoQuoteNoChargeSha256??null])).rows[0];
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,$3,'generation_task',$4,'success',$5::jsonb)",[input.workspaceId,input.actorId,input.stage==='video'?'fission.spend.video-authorize':'fission.spend.chat-authorize',input.taskId,JSON.stringify({authorizationId:row.id,stage:input.stage,capability:input.capability,maxRequestAmount:amount,currency:budget.currency,costBasisSha256:input.costBasisSha256,...(input.stage==='video'?{videoMaxClipSeconds:input.videoMaxClipSeconds,videoQuoteNoChargeSha256:input.videoQuoteNoChargeSha256}:{})})]);
    return {id:String(row.id),reused:false};
  });
}

/** Enforce declared reservations for explicitly budget-linked tasks; never auto-settle observed model fees. */
export async function dispatchFissionChat(input:AiGenerateInput,config:PlatformCapabilityConfig,capability:AiCapability,
  operation:(controls:{enforced:boolean;disableRetries?:boolean;beforeDispatch:()=>Promise<void>})=>Promise<AiGenerateResult>):Promise<AiGenerateResult> {
  try{await assertQualityDispatchAllowed(input.workspaceId,input.taskId);}
  catch(error){
    if(error instanceof HttpError&&error.code===qualityDispatchPausedCode)return {status:'failed',metadata:{errorCode:error.code,errorMessage:error.message,dispatchState:'not-dispatched'}};
    throw error;
  }
  const budget=(await query('SELECT budget_id FROM fission_spend_task_links WHERE workspace_id=$1 AND task_id=$2',[input.workspaceId,input.taskId]))?.rows[0];
  if(!budget)try{
    const version=(await query("SELECT input_snapshot->'outputQualityPolicy'->'qualityResilienceVersion' AS version FROM generation_tasks WHERE workspace_id=$1 AND id=$2",[input.workspaceId,input.taskId]))?.rows[0]?.version;
    return await operation({enforced:false,disableRetries:version!==undefined&&version!==null,beforeDispatch:async()=>{
    if((await query('SELECT 1 FROM fission_spend_task_links WHERE workspace_id=$1 AND task_id=$2',[input.workspaceId,input.taskId]))?.rowCount)
      fail('FISSION_SPEND_ENROLLMENT_CHANGED');
    await assertQualityDispatchAllowed(input.workspaceId,input.taskId);
  }});}catch(error){
    if(error instanceof HttpError&&error.code===qualityDispatchPausedCode)return {status:'failed',metadata:{errorCode:error.code,errorMessage:error.message,dispatchState:'not-dispatched'}};
    throw error;
  }
  const scope=requests.getStore();let commitmentId:string|undefined,started=false;
  try{
    if(!scope||scope.stage==='video'||scope.workspaceId!==input.workspaceId||scope.taskId!==input.taskId||pairs[scope.stage]!==capability)fail('FISSION_SPEND_JOURNAL_REQUIRED');
    const authorization=(await query('SELECT g.*,a.currency FROM fission_chat_spend_authorizations g JOIN fission_spend_budgets b ON b.id=g.budget_id JOIN fission_spend_accounts a ON a.id=b.account_id WHERE g.budget_id=$1 AND g.workspace_id=$2 AND g.stage=$3 AND g.capability=$4 AND g.valid_until>now()',[budget.budget_id,input.workspaceId,scope.stage,capability]))?.rows[0];
    const identity=config.identity;
    if(!authorization)fail('FISSION_SPEND_STAGE_AUTHORIZATION_REQUIRED');
    if(authorization.source_config_id!==identity.sourceConfigId||authorization.source_revision!==identity.sourceRevision
      ||authorization.binding_revision!==identity.bindingRevision||authorization.enterprise_revision!==identity.enterpriseRevision)fail('FISSION_SPEND_STAGE_SOURCE_CHANGED');
    const binding=createHash('sha256').update(JSON.stringify([scope.binding,authorization.id,input.model,config.model])).digest('hex');
    const result=await operation({enforced:true,beforeDispatch:async()=>{
      if(started)fail('FISSION_SPEND_ALREADY_DISPATCHED');
      if(scope.stage==='output-review')await assertOutputEvidenceDispatch(input.workspaceId,input.taskId,scope.requestKey);
      await assertQualityDispatchAllowed(input.workspaceId,input.taskId);
      if(new Date(authorization.valid_until).getTime()<=Date.now())fail('FISSION_SPEND_STAGE_AUTHORIZATION_EXPIRED');
      const held=await reserveFissionSpend({...scope,binding,amount:authorization.max_request_amount,currency:authorization.currency,costBasisSha256:authorization.cost_basis_sha256,supplierAccountSha256:authorization.supplier_account_sha256});
      commitmentId=held.id;
      await startFissionSpendDispatch({...scope,id:held.id});started=true;
    }});
    if(!started||!commitmentId)fail('FISSION_SPEND_DISPATCH_BOUNDARY_MISSING');
    const id=result.providerRequestId;
    if(typeof id==='string'&&/^[a-zA-Z0-9_:-]{6,128}$/.test(id)&&!/^sk[-_]/i.test(id)){
      try{await identifyFissionSpendRequest({...scope,id:commitmentId,providerRequestId:id});}
      catch{await markFissionSpendUnknown({...scope,id:commitmentId});}
    }
    if(result.status!=='succeeded')await markFissionSpendUnknown({...scope,id:commitmentId});
    return {...result,metadata:{...result.metadata,fissionSpendCommitmentId:commitmentId,fissionSpendSettlement:'pending-independent-reconciliation'}};
  }catch(error){
    if(commitmentId&&!started){
      // A committed dispatch can outlive its acknowledgement; a local flag cannot prove nonexecution.
      let state:string|undefined;
      try{state=(await query('SELECT r.status FROM fission_spend_commitments r JOIN fission_spend_budgets b ON b.id=r.budget_id WHERE r.id=$1 AND b.workspace_id=$2 AND r.task_id=$3 AND r.budget_id=$4',[commitmentId,input.workspaceId,input.taskId,budget.budget_id]))?.rows[0]?.status;}catch{}
      if(state!=='held'){
        if(state==='dispatching')try{await markFissionSpendUnknown({workspaceId:input.workspaceId,taskId:input.taskId,id:commitmentId});}catch{}
        throw new HttpError(409,'FISSION_SPEND_CHAT_EXECUTION_UNKNOWN','原模型金额派发状态无法确认，已保留占用，未重复提交供应商');
      }
    }
    if(started&&commitmentId){await markFissionSpendUnknown({workspaceId:input.workspaceId,taskId:input.taskId,id:commitmentId});throw error;}
    if(error instanceof HttpError&&(error.code.startsWith('FISSION_SPEND_')||error.code===qualityDispatchPausedCode||error.code==='OUTPUT_RECOVERY_DEADLINE_EXCEEDED'))return {status:'failed',metadata:{errorCode:error.code,errorMessage:error.message,dispatchState:'not-dispatched'}};
    throw error;
  }
}
