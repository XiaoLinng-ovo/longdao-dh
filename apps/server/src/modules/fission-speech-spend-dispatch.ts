import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query,withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { generationExecutionToken,assertGenerationExecution } from '../infrastructure/generation-execution.js';
import { assertCurrentTaskAccess } from '../infrastructure/task-access-context.js';
import { readPlatformCapabilities,capabilitySourceStatus } from '../infrastructure/ai-providers/platform-config.js';
import type { SpeechConfig } from '../infrastructure/ai-providers/speech.js';
import { referenceSpeechRequestKey,type ReferenceSpeechKind } from '../infrastructure/reference-speech-request-key.js';
import { originalSpeechFingerprint } from '../infrastructure/original-speech.js';
import { spendAmount,spendAmountText } from '../infrastructure/fission-spend-money.js';
import { reserveFissionSpend,startFissionSpendDispatch,identifyFissionSpendRequest,markFissionSpendUnknown } from './fission-spend-commitments.js';

type Stage='reference-asr'|'reference-ocr'|'speech';
type Scope={workspaceId:string;taskId:string;token:string;requestKey:string;stage:Stage};
type Proof={id:string;kind:string;model:string;secondaryRevision:string|null};
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export class FissionSpeechSpendError extends HttpError {
  constructor(code:string,readonly executionUnknown=false,status=409){super(status,code,'语音金额授权或原请求凭据不满足要求，未追加识别请求');}
}
export const isFissionSpeechNotDispatched=(error:unknown)=>error instanceof FissionSpeechSpendError&&!error.executionUnknown;
function fail(code:string):never{throw new FissionSpeechSpendError(code);}
function asDispatchError(error:unknown,started:boolean){
  return new FissionSpeechSpendError(error instanceof HttpError?error.code:'FISSION_SPEND_SPEECH_DISPATCH_FAILED',started,error instanceof HttpError?error.statusCode:409);
}
async function db(client:PoolClient|undefined,sql:string,values:unknown[]){return client?client.query(sql,values):query(sql,values);}
async function source(stage:Stage,client?:PoolClient){
  if(!['reference-asr','reference-ocr','speech'].includes(stage))fail('FISSION_SPEND_SPEECH_AUTHORIZATION_INVALID');
  const capability=stage==='speech'?'speech':'transcription';
  if(client){
    await client.query('SELECT 1 FROM platform_ai_capabilities WHERE capability=$1 FOR SHARE',[capability]);
    await client.query('SELECT c.id FROM ai_model_configs c JOIN platform_ai_capabilities p ON p.source_config_id=c.id WHERE p.capability=$1 FOR SHARE OF c',[capability]);
  }
  const [row]=await readPlatformCapabilities(capability,client);
  if(!row?.enabled||['unavailable','incomplete'].includes(capabilitySourceStatus(row)))fail('FISSION_SPEND_SPEECH_SOURCE_UNAVAILABLE');
  const binding={configId:row.sourceConfigId??'platform:'+capability,sourceRevision:row.sourceRevision??null,
    bindingUpdatedAt:new Date(row.configUpdatedAt).toISOString(),baseUrl:row.baseUrl!.trim().replace(/\/+$/,''),primaryModel:row.model!.trim(),
    credentialSha256:createHash('sha256').update(row.apiKey!.trim()).digest('hex'),...(stage==='speech'?{voice:row.voice}:{})};
  return {...binding,sourceBindingSha256:hash(binding)};
}
/** Internal read only; never returns the credential or enrolls an enterprise. */
export async function readFissionSpeechSourceBinding(stage:Stage){const s=await source(stage);return {sourceBindingSha256:s.sourceBindingSha256,primaryModel:s.primaryModel};}

type Authorization={workspaceId:string;taskId:string;actorId:string;stage:Stage;requestModel:string;secondaryRevision?:string;
  sourceBindingSha256:string;maxRequestUnits:number;maxRequestAmount:string;costBasisSha256:string;supplierAccountSha256:string;validUntil:string};
/** Explicit risk declaration only, not proof of a supplier ceiling or internal-service zero cost. */
export async function authorizeFissionSpeechSpend(input:Authorization){
  const amount=spendAmountText(spendAmount(input.maxRequestAmount));
  if(!['reference-asr','reference-ocr','speech'].includes(input.stage)||typeof input.requestModel!=='string'||!input.requestModel.trim()||input.requestModel!==input.requestModel.trim()||input.requestModel.length>160
    ||!digest(input.sourceBindingSha256)||!digest(input.costBasisSha256)||!digest(input.supplierAccountSha256)
    ||input.secondaryRevision!==undefined&&!digest(input.secondaryRevision)||!Number.isInteger(input.maxRequestUnits)||input.maxRequestUnits<1||input.maxRequestUnits>(input.stage==='speech'?1200:600)
    ||!Number.isFinite(Date.parse(input.validUntil))||Date.parse(input.validUntil)<=Date.now())fail('FISSION_SPEND_SPEECH_AUTHORIZATION_INVALID');
  return withTransaction(async c=>{
    const actor=(await c.query("SELECT w.organization_id FROM workspaces w JOIN organizations o ON o.id=w.organization_id AND o.status='active' JOIN memberships m ON m.workspace_id=w.id AND m.user_id=$2 AND m.status='active' JOIN users u ON u.id=m.user_id AND u.lifecycle_status='active' AND NOT EXISTS(SELECT 1 FROM user_access_policies p WHERE p.user_id=u.id AND (p.status<>'active' OR NOT p.can_use_platform)) WHERE w.id=$1 AND (m.role='tenant_admin' OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id)) FOR SHARE OF w,o,m,u",[input.workspaceId,input.actorId])).rows[0];
    if(!actor)throw new HttpError(403,'FISSION_SPEND_ADMIN_REQUIRED');
    const budget=(await c.query('SELECT l.budget_id FROM fission_spend_task_links l JOIN fission_spend_budgets b ON b.id=l.budget_id AND b.workspace_id=l.workspace_id JOIN fission_spend_accounts a ON a.id=b.account_id AND a.organization_id=$3 WHERE l.workspace_id=$1 AND l.task_id=$2',[input.workspaceId,input.taskId,actor.organization_id])).rows[0];
    if(!budget)fail('FISSION_SPEND_BUDGET_REQUIRED');
    const current=await source(input.stage,c);
    if(current.sourceBindingSha256!==input.sourceBindingSha256)fail('FISSION_SPEND_SPEECH_SOURCE_CHANGED');
    if(input.stage==='reference-ocr'&&(input.requestModel!=='gateway-subtitle-ocr'||input.secondaryRevision!==undefined)
      ||input.stage==='speech'&&(input.requestModel!==current.primaryModel||input.secondaryRevision!==undefined)
      ||input.stage==='reference-asr'&&(input.requestModel===current.primaryModel?input.secondaryRevision!==undefined:!digest(input.secondaryRevision)))fail('FISSION_SPEND_SPEECH_AUTHORIZATION_INVALID');
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['fission-speech-spend:'+budget.budget_id+':'+input.stage+':'+input.requestModel]);
    const validUntil=new Date(input.validUntil).toISOString();
    const old=(await c.query('SELECT * FROM fission_speech_spend_authorizations WHERE budget_id=$1 AND stage=$2 AND request_model=$3',[budget.budget_id,input.stage,input.requestModel])).rows[0];
    if(old){
      if(old.workspace_id!==input.workspaceId||old.secondary_revision!==(input.secondaryRevision??null)||old.source_binding_sha256!==input.sourceBindingSha256
        ||old.max_request_units!==input.maxRequestUnits||spendAmount(old.max_request_amount)!==spendAmount(amount)||old.cost_basis_sha256!==input.costBasisSha256
        ||old.supplier_account_sha256!==input.supplierAccountSha256||new Date(old.valid_until).toISOString()!==validUntil)fail('FISSION_SPEND_SPEECH_AUTHORIZATION_CHANGED');
      return {id:String(old.id),reused:true};
    }
    const row=(await c.query('INSERT INTO fission_speech_spend_authorizations(budget_id,workspace_id,stage,request_model,secondary_revision,source_binding_sha256,max_request_units,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id',[budget.budget_id,input.workspaceId,input.stage,input.requestModel,input.secondaryRevision??null,input.sourceBindingSha256,input.maxRequestUnits,amount,input.costBasisSha256,input.supplierAccountSha256,validUntil,input.actorId])).rows[0];
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,'fission.spend.speech-authorize','generation_task',$3,'success',$4::jsonb)",[input.workspaceId,input.actorId,input.taskId,JSON.stringify({authorizationId:row.id,stage:input.stage,requestModel:input.requestModel,maxRequestUnits:input.maxRequestUnits,maxRequestAmount:amount,sourceBindingSha256:input.sourceBindingSha256})]);
    return {id:String(row.id),reused:false};
  });
}

async function proof(scope:Scope,model:string,units:number,client?:PoolClient,payload?:{config:SpeechConfig;body:FormData|string}):Promise<Proof>{
  const task=(await db(client,"SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3",[scope.taskId,scope.workspaceId,scope.token]))?.rowCount;
  if(!task)fail('GENERATION_EXECUTION_REPLACED');
  if(scope.stage==='speech'){
    if(typeof payload?.body!=='string')fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
    let body:unknown;try{body=JSON.parse(payload.body);}catch{fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');}
    const value=body as {model?:unknown;voice?:unknown;input?:unknown;response_format?:unknown};
    if(!value||typeof value.input!=='string'||value.input.length!==units||value.model!==model||value.voice!==payload.config.voice||value.response_format!=='wav')fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
    const assets=(await db(client,"SELECT id,metadata FROM assets WHERE workspace_id=$1 AND status='pending' AND deleted_at IS NULL AND asset_type='audio' AND metadata->>'kind'='ai-original-speech' AND metadata->>'speechDispatchTaskId'=$2 AND metadata->>'fingerprint'=$3 LIMIT 2",[scope.workspaceId,scope.taskId,scope.requestKey]))?.rows??[];
    if(assets.length!==1)fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
    const asset=assets[0],meta=asset.metadata;
    if(typeof meta.language!=='string'||!Number.isFinite(meta.targetSeconds)||meta.targetSeconds<=0||meta.targetSeconds>60
      ||originalSpeechFingerprint(payload.config,value.input,meta.language,meta.targetSeconds)!==scope.requestKey)fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
    return {id:asset.id,kind:'speech-cache',model,secondaryRevision:null};
  }
  if(scope.stage==='reference-asr'){
    const native=(await db(client,"SELECT id,kind,model,model_revision,source_request_id,status,owner_token FROM native_speech_recovery_requests WHERE workspace_id=$1 AND task_id=$2 AND request_key=$3",[scope.workspaceId,scope.taskId,scope.requestKey]))?.rows[0];
    if(native){
      if(native.status!=='running'||native.owner_token!==scope.token||native.source_request_id!==null||native.model!==model)fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
      return {id:native.id,kind:native.kind,model,secondaryRevision:native.kind==='secondary'?native.model_revision:null};
    }
  }
  const chunks=(await db(client,"SELECT c.*,r.id AS run_id,r.secondary_asr FROM reference_analysis_chunks c JOIN reference_analysis_runs r ON r.id=c.run_id AND r.workspace_id=c.workspace_id WHERE r.workspace_id=$1 AND r.task_id=$2 AND r.owner_token=$3 AND c.owner_token=$3 AND r.deadline_at>now() AND r.lease_until>now() AND c.status='running' AND c.attempts>0 AND (($4='reference-ocr' AND c.kind='ocr') OR ($4='reference-asr' AND c.kind IN ('audio','repair','boundary','primary-repair','secondary-repair'))) ORDER BY c.id LIMIT 65",[scope.workspaceId,scope.taskId,scope.token,scope.stage]))?.rows??[];
  if(chunks.length>64)fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
  for(const c of chunks){
    if(referenceSpeechRequestKey({workspaceId:scope.workspaceId,runId:c.run_id,chunkId:c.id,kind:c.kind as ReferenceSpeechKind,attempts:c.attempts})!==scope.requestKey)continue;
    if(Math.abs(c.input_end_seconds-c.input_start_seconds-units)>.001)fail('FISSION_SPEND_SPEECH_UNITS_CHANGED');
    const secondary=c.kind==='secondary-repair'?c.secondary_asr?.selection:null;
    if(c.kind==='secondary-repair'&&(!secondary||secondary.model!==model||!digest(secondary.revision)))fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
    return {id:c.id,kind:c.kind,model,secondaryRevision:secondary?.revision??null};
  }
  return fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
}

async function bodyHash(body:FormData|string){
  if(typeof body==='string')return hash(['json',body]);
  const digest=createHash('sha256');
  for(const [key,value]of body.entries()){
    if(typeof value==='string'){digest.update(JSON.stringify([key,'text',value]));continue;}
    digest.update(JSON.stringify([key,'file',value.name,value.type,value.size]));
    const reader=value.stream().getReader();
    try{while(true){const part=await reader.read();if(part.done)break;digest.update(part.value);}}
    finally{reader.releaseLock();}
  }
  return digest.digest('hex');
}

/** Only real current journal keys can adapt budgeted ASR/OCR; naked calls still use the closed guard. */
export async function prepareFissionSpeechSpend(input:{config:SpeechConfig;stage:Stage;body:FormData|string;units:number;requestKey?:string;
  secondarySelection:(primaryModel:string)=>Promise<{model:string;revision:string}|null>}){
  const token=generationExecutionToken();if(!token)return null;
  const task=(await query("SELECT t.id,t.workspace_id,l.budget_id FROM generation_tasks t LEFT JOIN fission_spend_task_links l ON l.task_id=t.id AND l.workspace_id=t.workspace_id WHERE t.execution_token=$1 AND t.status='running'",[token]))?.rows[0];
  if(!task)fail('GENERATION_EXECUTION_REPLACED');
  if(!task.budget_id||!input.requestKey)return null;
  if(!digest(input.requestKey)||input.config.workspaceId&&input.config.workspaceId!==task.workspace_id)fail('FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
  if(!Number.isFinite(input.units)||input.units<=0||input.units>(input.stage==='speech'?1200:600))fail('FISSION_SPEND_SPEECH_UNITS_CHANGED');
  const scope:Scope={workspaceId:task.workspace_id,taskId:task.id,token,requestKey:input.requestKey,stage:input.stage};
  const model=input.stage==='reference-ocr'?'gateway-subtitle-ocr':input.stage==='speech'?input.config.speechModel:input.config.transcriptionModel;
  const saved=await proof(scope,model,input.units,undefined,input);
  const grant=(await query('SELECT g.*,a.currency FROM fission_speech_spend_authorizations g JOIN fission_spend_budgets b ON b.id=g.budget_id JOIN fission_spend_accounts a ON a.id=b.account_id WHERE g.budget_id=$1 AND g.workspace_id=$2 AND g.stage=$3 AND g.request_model=$4 AND g.valid_until>now()',[task.budget_id,scope.workspaceId,scope.stage,model]))?.rows[0];
  if(!grant)fail('FISSION_SPEND_SPEECH_AUTHORIZATION_REQUIRED');
  if(Math.ceil(input.units)>grant.max_request_units)fail('FISSION_SPEND_SPEECH_UNITS_UNAUTHORIZED');
  let started=false,commitmentId:string|undefined;
  const check=async(client?:PoolClient)=>{
    if(!client){await assertGenerationExecution(scope.taskId,scope.workspaceId);await assertCurrentTaskAccess();}
    const current=await source(scope.stage,client),config=input.config;
    if(grant.source_binding_sha256!==current.sourceBindingSha256||config.configId!==current.configId||(config.sourceRevision??null)!==current.sourceRevision
      ||config.bindingUpdatedAt!==current.bindingUpdatedAt||config.baseUrl.trim().replace(/\/+$/,'')!==current.baseUrl
      ||createHash('sha256').update(config.apiKey).digest('hex')!==current.credentialSha256||scope.stage==='speech'&&(config.voice!==current.voice||model!==current.primaryModel))fail('FISSION_SPEND_SPEECH_SOURCE_CHANGED');
    const live=await proof(scope,model,input.units,client,input);
    if(live.id!==saved.id||live.kind!==saved.kind||live.secondaryRevision!==saved.secondaryRevision||grant.secondary_revision!==saved.secondaryRevision
      ||saved.secondaryRevision===null&&scope.stage==='reference-asr'&&model!==current.primaryModel)fail('FISSION_SPEND_SPEECH_SOURCE_CHANGED');
    if(!(await db(client,'SELECT 1 FROM fission_speech_spend_authorizations WHERE id=$1 AND valid_until>now()',[grant.id]))?.rowCount)fail('FISSION_SPEND_SPEECH_AUTHORIZATION_EXPIRED');
    return current;
  };
  await check();
  const payloadSha256=await bodyHash(input.body),keyHash=hash([scope.stage,scope.requestKey]);
  const requestKey=keyHash.slice(0,8)+'-'+keyHash.slice(8,12)+'-'+keyHash.slice(12,16)+'-'+keyHash.slice(16,20)+'-'+keyHash.slice(20,32);
  const binding=hash([grant.id,saved.id,saved.kind,saved.secondaryRevision,input.units,payloadSha256,scope.requestKey]);
  return {
    async start(){
      try{
        const current=await check();
        if(saved.secondaryRevision!==null){const selection=await input.secondarySelection(current.primaryModel);if(selection?.model!==model||selection.revision!==saved.secondaryRevision)fail('FISSION_SPEND_SPEECH_SOURCE_CHANGED');}
        const held=await reserveFissionSpend({...scope,requestKey,binding,amount:grant.max_request_amount,currency:grant.currency,costBasisSha256:grant.cost_basis_sha256,supplierAccountSha256:grant.supplier_account_sha256});commitmentId=held.id;
        await withTransaction(async c=>{await startFissionSpendDispatch({...scope,id:held.id},c);await check(c);});started=true;
        await check();
      }catch(error){
        if(commitmentId&&!started){
          // COMMIT may have succeeded without an acknowledgement; only a held row proves this boundary was not crossed.
          let state:string|undefined;
          try{state=(await query('SELECT r.status FROM fission_spend_commitments r JOIN fission_spend_budgets b ON b.id=r.budget_id WHERE r.id=$1 AND b.workspace_id=$2 AND r.task_id=$3 AND r.budget_id=$4',[commitmentId,scope.workspaceId,scope.taskId,task.budget_id]))?.rows[0]?.status;}catch{}
          if(state!=='held'){
            if(state==='dispatching')try{await markFissionSpendUnknown({...scope,id:commitmentId});}catch{}
            throw new FissionSpeechSpendError('FISSION_SPEND_SPEECH_EXECUTION_UNKNOWN',true);
          }
        }
        if(started&&commitmentId)try{await markFissionSpendUnknown({...scope,id:commitmentId});}catch{}
        throw asDispatchError(error,started);
      }
    },
    async identify(providerId:string|null){
      if(!started||!commitmentId||!providerId||!/^[-a-zA-Z0-9_:]{6,128}$/.test(providerId)||/^sk[-_]/i.test(providerId))return;
      try{await identifyFissionSpendRequest({...scope,id:commitmentId,providerRequestId:providerId});}
      catch{await markFissionSpendUnknown({...scope,id:commitmentId});}
    },
    async failed(){if(started&&commitmentId)await markFissionSpendUnknown({...scope,id:commitmentId});},
  };
}
