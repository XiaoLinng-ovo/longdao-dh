import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {HttpError} from '../infrastructure/http.js';
import {generationExecutionToken,assertGenerationExecution} from '../infrastructure/generation-execution.js';
import {assertCurrentTaskAccess} from '../infrastructure/task-access-context.js';
import {assertNoUnadaptedFissionSpend} from '../infrastructure/fission-spend-dispatch-guard.js';
import {resolveDoubaoSearchRuntimeConfig,type DoubaoSearchRuntimeConfig} from './settings/api-credentials.js';
import {spendAmount,spendAmountText} from '../infrastructure/fission-spend-money.js';
import {reserveFissionSpend,startFissionSpendDispatch,identifyFissionSpendRequest,markFissionSpendUnknown} from './fission-spend-commitments.js';

type Scope={workspaceId:string;taskId:string;requestKey:string;binding:string};
const context=new AsyncLocalStorage<Scope>();
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export class FissionLookupSpendError extends HttpError {
  constructor(code:string,readonly executionUnknown=false,status=409){super(status,code,'检索金额授权或原请求凭据不满足要求，未追加检索');}
}
export function isFissionLookupNotDispatched(error:unknown):error is FissionLookupSpendError{return error instanceof FissionLookupSpendError&&!error.executionUnknown;}
function fail(code:string):never{throw new FissionLookupSpendError(code);}
const db=(client:PoolClient|undefined,sql:string,values:unknown[])=>client?client.query(sql,values):query(sql,values);

function sourceBinding(config:DoubaoSearchRuntimeConfig){
  if(!config.enabled||!config.apiKey||!config.model||!/(?:^|\/)responses(?:\?|$)/i.test(config.endpoint))fail('FISSION_SPEND_LOOKUP_SOURCE_UNAVAILABLE');
  let url:URL;try{url=new URL(config.baseUrl.replace(/\/$/,'')+'/'+config.endpoint.replace(/^\//,''));}catch{fail('FISSION_SPEND_LOOKUP_SOURCE_UNAVAILABLE');}
  if(!['http:','https:'].includes(url!.protocol)||url!.username||url!.password||url!.hash||url!.search)fail('FISSION_SPEND_LOOKUP_SOURCE_UNAVAILABLE');
  return sha({source:config.source,endpoint:url!.href,model:config.model,credentialSha256:sha(config.apiKey)});
}
export async function readFissionLookupSourceBinding(workspaceId:string){return {sourceBindingSha256:sourceBinding(await resolveDoubaoSearchRuntimeConfig(workspaceId))};}
export function withFissionLookupRequest<T>(scope:Scope,run:()=>Promise<T>){return context.run(scope,run);}

/** Do not create a running lookup receipt for an unadapted budget task. */
export async function assertFissionLookupCanClaim(scope:{workspaceId:string;taskId:string},client:PoolClient):Promise<boolean>{
  const linked=(await client.query('SELECT budget_id FROM fission_spend_task_links WHERE workspace_id=$1 AND task_id=$2',[scope.workspaceId,scope.taskId])).rows[0];
  if(!linked)return false;
  if(!(await client.query('SELECT 1 FROM fission_lookup_spend_authorizations WHERE budget_id=$1 AND workspace_id=$2 AND valid_until>now()',[linked.budget_id,scope.workspaceId])).rowCount)
    await assertNoUnadaptedFissionSpend('reference-lookup');
  return true;
}

export async function authorizeFissionLookupSpend(input:{workspaceId:string;taskId:string;actorId:string;sourceBindingSha256:string;maxInputBytes:number;maxKeywords:2;maxRequestAmount:string;costBasisSha256:string;supplierAccountSha256:string;validUntil:string}){
  const amount=spendAmountText(spendAmount(input.maxRequestAmount));
  if(!digest(input.sourceBindingSha256)||!digest(input.costBasisSha256)||!digest(input.supplierAccountSha256)||!Number.isInteger(input.maxInputBytes)||input.maxInputBytes<1||input.maxInputBytes>131072||input.maxKeywords!==2||!Number.isFinite(Date.parse(input.validUntil))||Date.parse(input.validUntil)<=Date.now())fail('FISSION_SPEND_LOOKUP_AUTHORIZATION_INVALID');
  return withTransaction(async c=>{
    const actor=(await c.query("SELECT w.organization_id FROM workspaces w JOIN organizations o ON o.id=w.organization_id AND o.status='active' JOIN memberships m ON m.workspace_id=w.id AND m.user_id=$2 AND m.status='active' JOIN users u ON u.id=m.user_id AND u.lifecycle_status='active' AND NOT EXISTS(SELECT 1 FROM user_access_policies p WHERE p.user_id=u.id AND (p.status<>'active' OR NOT p.can_use_platform)) WHERE w.id=$1 AND (m.role='tenant_admin' OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id)) FOR SHARE OF w,o,m,u",[input.workspaceId,input.actorId])).rows[0];
    if(!actor)throw new HttpError(403,'FISSION_SPEND_ADMIN_REQUIRED');
    const budget=(await c.query('SELECT l.budget_id FROM fission_spend_task_links l JOIN fission_spend_budgets b ON b.id=l.budget_id AND b.workspace_id=l.workspace_id JOIN fission_spend_accounts a ON a.id=b.account_id AND a.organization_id=$3 WHERE l.workspace_id=$1 AND l.task_id=$2',[input.workspaceId,input.taskId,actor.organization_id])).rows[0];
    if(!budget)fail('FISSION_SPEND_BUDGET_REQUIRED');
    if((await readFissionLookupSourceBinding(input.workspaceId)).sourceBindingSha256!==input.sourceBindingSha256)fail('FISSION_SPEND_LOOKUP_SOURCE_CHANGED');
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['fission-lookup-spend:'+budget.budget_id]);
    const old=(await c.query('SELECT * FROM fission_lookup_spend_authorizations WHERE budget_id=$1',[budget.budget_id])).rows[0],validUntil=new Date(input.validUntil).toISOString();
    if(old){
      if(old.workspace_id!==input.workspaceId||old.source_binding_sha256!==input.sourceBindingSha256||old.max_input_bytes!==input.maxInputBytes||old.max_keywords!==input.maxKeywords||spendAmount(old.max_request_amount)!==spendAmount(amount)||old.cost_basis_sha256!==input.costBasisSha256||old.supplier_account_sha256!==input.supplierAccountSha256||new Date(old.valid_until).toISOString()!==validUntil)fail('FISSION_SPEND_LOOKUP_AUTHORIZATION_CHANGED');
      return {id:String(old.id),reused:true};
    }
    const row=(await c.query('INSERT INTO fission_lookup_spend_authorizations(budget_id,workspace_id,source_binding_sha256,max_input_bytes,max_keywords,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',[budget.budget_id,input.workspaceId,input.sourceBindingSha256,input.maxInputBytes,input.maxKeywords,amount,input.costBasisSha256,input.supplierAccountSha256,validUntil,input.actorId])).rows[0];
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,'fission.spend.lookup-authorize','generation_task',$3,'success',$4::jsonb)",[input.workspaceId,input.actorId,input.taskId,JSON.stringify({authorizationId:row.id,sourceBindingSha256:input.sourceBindingSha256,maxInputBytes:input.maxInputBytes,maxKeywords:input.maxKeywords,maxRequestAmount:amount})]);
    return {id:String(row.id),reused:false};
  });
}

export async function prepareFissionLookupSpend(input:{workspaceId:string;taskId:string;config:DoubaoSearchRuntimeConfig;body:string}){
  const token=generationExecutionToken();if(!token)return null;
  const task=(await query("SELECT t.id,t.workspace_id,l.budget_id FROM generation_tasks t LEFT JOIN fission_spend_task_links l ON l.task_id=t.id AND l.workspace_id=t.workspace_id WHERE t.execution_token=$1 AND t.status='running'",[token]))?.rows[0];
  if(!task)fail('GENERATION_EXECUTION_REPLACED');
  if(!task.budget_id)return null;
  const scope=context.getStore();
  if(!scope||scope.workspaceId!==task.workspace_id||scope.taskId!==task.id||input.workspaceId!==scope.workspaceId||input.taskId!==scope.taskId)fail('FISSION_SPEND_LOOKUP_JOURNAL_REQUIRED');
  const grant=(await query('SELECT g.*,a.currency FROM fission_lookup_spend_authorizations g JOIN fission_spend_budgets b ON b.id=g.budget_id JOIN fission_spend_accounts a ON a.id=b.account_id WHERE g.budget_id=$1 AND g.workspace_id=$2 AND g.valid_until>now()',[task.budget_id,scope.workspaceId]))?.rows[0];
  if(!grant)fail('FISSION_SPEND_LOOKUP_AUTHORIZATION_REQUIRED');
  if(Buffer.byteLength(input.body)>grant.max_input_bytes)fail('FISSION_SPEND_LOOKUP_INPUT_UNAUTHORIZED');
  const body=JSON.parse(input.body) as {model?:unknown;tools?:unknown};
  if(body.model!==input.config.model||JSON.stringify(body.tools)!==JSON.stringify([{type:'web_search',max_keyword:2}]))fail('FISSION_SPEND_LOOKUP_INPUT_UNAUTHORIZED');
  const payloadSha256=sha(input.body);
  const check=async(client?:PoolClient,state='not-dispatched')=>{
    if(!client){await assertCurrentTaskAccess();await assertGenerationExecution(scope.taskId,scope.workspaceId);
      if(sourceBinding(input.config)!==grant.source_binding_sha256||(await readFissionLookupSourceBinding(scope.workspaceId)).sourceBindingSha256!==grant.source_binding_sha256)fail('FISSION_SPEND_LOOKUP_SOURCE_CHANGED');}
    const receipt=(await db(client,"SELECT 1 FROM reference_review_requests q JOIN reference_review_runs v ON v.task_id=q.task_id AND v.workspace_id=q.workspace_id JOIN reference_analysis_runs r ON r.task_id=q.task_id AND r.workspace_id=q.workspace_id JOIN generation_tasks t ON t.id=q.task_id AND t.workspace_id=q.workspace_id WHERE q.id=$1 AND q.workspace_id=$2 AND q.task_id=$3 AND q.stage='lookup' AND q.status='running' AND q.input_binding=$4 AND q.owner_token=$5 AND r.owner_token=$5 AND r.deadline_at>now() AND r.lease_until>now() AND t.status='running' AND t.execution_token=$5 AND q.lookup_dispatch_state=$6 AND (q.lookup_payload_sha256 IS NULL OR q.lookup_payload_sha256=$7)",[scope.requestKey,scope.workspaceId,scope.taskId,scope.binding,token,state,payloadSha256]))?.rowCount;
    if(!receipt)fail('FISSION_SPEND_LOOKUP_JOURNAL_REQUIRED');
    if(!(await db(client,'SELECT 1 FROM fission_lookup_spend_authorizations WHERE id=$1 AND valid_until>now()',[grant.id]))?.rowCount)fail('FISSION_SPEND_LOOKUP_AUTHORIZATION_EXPIRED');
  };
  await check();
  const frozen=await query("UPDATE reference_review_requests SET lookup_payload_sha256=$4 WHERE id=$1 AND workspace_id=$2 AND task_id=$3 AND status='running' AND owner_token=$5 AND lookup_dispatch_state='not-dispatched' AND (lookup_payload_sha256 IS NULL OR lookup_payload_sha256=$4) RETURNING id",[scope.requestKey,scope.workspaceId,scope.taskId,payloadSha256,token]);
  if(!frozen?.rowCount)fail('FISSION_SPEND_LOOKUP_INPUT_CHANGED');
  let commitmentId:string|undefined,started=false;
  const cash={...scope,stage:'reference-lookup' as const},binding=sha([grant.id,scope.binding,input.body]);
  return {
    async start(){
      try{await check();const held=await reserveFissionSpend({...cash,binding,amount:grant.max_request_amount,currency:grant.currency,costBasisSha256:grant.cost_basis_sha256,supplierAccountSha256:grant.supplier_account_sha256});commitmentId=held.id;
        if(held.status!=='held'){started=['dispatching','unknown-execution','settled'].includes(held.status);fail('FISSION_SPEND_ALREADY_DISPATCHED');}
        await withTransaction(async c=>{
          const marked=await c.query("UPDATE reference_review_requests SET lookup_dispatch_state='dispatching' WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND status='running' AND lookup_dispatch_state='not-dispatched' AND lookup_payload_sha256=$4 RETURNING id",[scope.requestKey,scope.workspaceId,token,payloadSha256]);
          if(!marked.rowCount)fail('FISSION_SPEND_LOOKUP_JOURNAL_REQUIRED');
          await startFissionSpendDispatch({...cash,id:held.id},c);await check(c,'dispatching');
        });started=true;await check(undefined,'dispatching');
      }catch(error){
        if(!started&&commitmentId){
          try{
            const persisted=(await query('SELECT status FROM fission_spend_commitments WHERE id=$1 AND task_id=$2 AND stage=$3',[commitmentId,scope.taskId,'reference-lookup']))?.rows[0];
            started=!persisted||['dispatching','unknown-execution','settled'].includes(persisted.status);
          }catch{started=true;}
        }
        if(started&&commitmentId)await markFissionSpendUnknown({...cash,id:commitmentId});
        throw new FissionLookupSpendError(error instanceof HttpError?error.code:'FISSION_SPEND_LOOKUP_DISPATCH_FAILED',started,error instanceof HttpError?error.statusCode:409);
      }
    },
    async identify(id:string|null){if(!commitmentId||!id||!/^[-a-zA-Z0-9_:]{6,128}$/.test(id)||/^sk[-_]/i.test(id))return;try{await identifyFissionSpendRequest({...cash,id:commitmentId,providerRequestId:id});}catch{await markFissionSpendUnknown({...cash,id:commitmentId});}},
    async failed(){if(started&&commitmentId)await markFissionSpendUnknown({...cash,id:commitmentId});},
  };
}
