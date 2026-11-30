import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import type { VideoConfig } from '../infrastructure/ai-providers/video.js';
import { videoRequestSpec } from '../infrastructure/ai-providers/video-request.js';
import type { VideoQuoteEvidence } from '../infrastructure/ai-providers/video-quote-evidence.js';
import { spendAmount } from '../infrastructure/fission-spend-money.js';
import { assertNoUnadaptedFissionSpend } from '../infrastructure/fission-spend-dispatch-guard.js';
import { reserveFissionSpend,startFissionSpendDispatch,identifyFissionSpendRequest,markFissionSpendUnknown } from './fission-spend-commitments.js';
import { startShotSubmission } from './original-shot-attempts.js';
import { requireEnterpriseCapability } from '../infrastructure/ai-providers/enterprise-config.js';
import { assertGenerationExecution } from '../infrastructure/generation-execution.js';
import { assertCurrentTaskAccess } from '../infrastructure/task-access-context.js';

type Scope={workspaceId:string;taskId:string;attemptId:string;seconds:number;config:VideoConfig};
type Controls={config:VideoConfig;attemptId:string;started:()=>boolean;check:()=>Promise<void>};
const dispatches=new AsyncLocalStorage<Controls>();
function fail(code:string):never{throw new HttpError(409,code,'视频金额授权、报价或提交状态不满足要求，未追加视频生成请求');}

/** Only the real shot service installs this runtime context; configuration JSON cannot bypass it. */
export async function assertFissionVideoRequest(config:VideoConfig,stage:'quote'|'submit',requestKey?:string,afterSubmitting=false){
  const current=dispatches.getStore();
  if(!current){await assertNoUnadaptedFissionSpend('video');return;}
  if(current.config!==config||stage==='submit'&&requestKey!==current.attemptId)fail('FISSION_SPEND_VIDEO_SCOPE_CHANGED');
  if(afterSubmitting&& !current.started())fail('FISSION_SPEND_VIDEO_DISPATCH_BOUNDARY_MISSING');
  await current.check();
}

/** No automatic enrollment, no verified supplier price assertion, no settlement from quote/job status. */
export async function prepareFissionVideoSpend(scope:Scope){
  const budget=(await query('SELECT budget_id FROM fission_spend_task_links WHERE workspace_id=$1 AND task_id=$2',[scope.workspaceId,scope.taskId]))?.rows[0];
  if(!budget)return null;
  if(!videoRequestSpec(scope.config))fail('FISSION_SPEND_VIDEO_PROTOCOL_UNSUPPORTED');
  const authorization=(await query("SELECT g.*,a.currency FROM fission_chat_spend_authorizations g JOIN fission_spend_budgets b ON b.id=g.budget_id JOIN fission_spend_accounts a ON a.id=b.account_id WHERE g.budget_id=$1 AND g.workspace_id=$2 AND g.stage='video' AND g.capability='video_generation' AND g.valid_until>now()",[budget.budget_id,scope.workspaceId]))?.rows[0];
  if(!authorization)fail('FISSION_SPEND_VIDEO_AUTHORIZATION_REQUIRED');
  if(!Number.isInteger(scope.seconds)||scope.seconds<4||scope.seconds>authorization.video_max_clip_seconds)fail('FISSION_SPEND_VIDEO_DURATION_UNAUTHORIZED');
  const attempt=(await query("SELECT a.request_snapshot,a.spend_origin_attempt_id FROM original_shot_attempts a JOIN fission_original_shots s ON s.current_attempt_id=a.id AND s.id=a.shot_id WHERE a.id=$1 AND s.workspace_id=$2 AND s.task_id=$3 AND a.status='prepared' AND a.provider_job_id IS NULL",[scope.attemptId,scope.workspaceId,scope.taskId]))?.rows[0];
  const snapshot=attempt?.request_snapshot;
  if(!snapshot||snapshot.version!==1||snapshot.seconds!==scope.seconds||snapshot.model!==scope.config.model||snapshot.size!==scope.config.size
    ||snapshot.sourceConfigId!==scope.config.identity?.sourceConfigId||snapshot.sourceRevision!==scope.config.identity?.sourceRevision)fail('FISSION_SPEND_VIDEO_ATTEMPT_CHANGED');
  const requestKey=attempt.spend_origin_attempt_id??scope.attemptId;
  const old=(await query('SELECT status,task_id FROM fission_spend_commitments WHERE budget_id=$1 AND request_key=$2',[budget.budget_id,requestKey]))?.rows[0];
  if(old&&old.task_id!==scope.taskId)fail('FISSION_SPEND_INHERITED_REQUEST');
  if(old&&old.status!=='held')fail('FISSION_SPEND_VIDEO_EXECUTION_UNKNOWN');
  const binding=createHash('sha256').update(JSON.stringify([authorization.id,scope.attemptId,scope.seconds,snapshot])).digest('hex');
  let started=false,quote:VideoQuoteEvidence|undefined,commitmentId:string|undefined;
  const check=async(client?:PoolClient)=>{
    if(!client){await assertGenerationExecution(scope.taskId,scope.workspaceId);await assertCurrentTaskAccess();}
    const id=scope.config.identity;
    if(!id||id.sourceConfigId!==authorization.source_config_id||id.sourceRevision!==authorization.source_revision
      ||id.bindingRevision!==authorization.binding_revision||id.enterpriseRevision!==authorization.enterprise_revision)fail('FISSION_SPEND_VIDEO_SOURCE_CHANGED');
    const sql="SELECT c.model FROM fission_chat_spend_authorizations g JOIN workspaces w ON w.id=g.workspace_id JOIN organizations o ON o.id=w.organization_id AND o.status='active' JOIN enterprise_ai_configs c ON c.organization_id=o.id AND c.id=g.source_config_id AND c.runtime_revision=g.source_revision AND c.enabled AND c.deleted_at IS NULL AND c.secret IS NOT NULL JOIN enterprise_ai_settings s ON s.organization_id=o.id AND s.enabled AND s.revision=g.enterprise_revision JOIN enterprise_ai_bindings b ON b.organization_id=o.id AND b.config_id=c.id AND b.capability='video_generation' AND b.revision=g.binding_revision WHERE g.id=$1 AND g.valid_until>now()";
    const row=(client?await client.query(sql+' FOR SHARE OF g,w,o,c,s,b',[authorization.id]):await query(sql,[authorization.id]))?.rows[0];
    if(!row||row.model!==scope.config.model)fail('FISSION_SPEND_VIDEO_SOURCE_CHANGED');
    if(!client){
      const selected=await requireEnterpriseCapability(scope.workspaceId,'video_generation');
      if(selected.apiKey!==scope.config.apiKey||selected.baseUrl.replace(/\/+$/,'')!==scope.config.baseUrl.replace(/\/+$/,'')||selected.model!==scope.config.model)
        fail('FISSION_SPEND_VIDEO_SOURCE_CHANGED');
    }
  };
  await check();
  return {
    run:<T>(operation:()=>Promise<T>)=>dispatches.run({config:scope.config,attemptId:scope.attemptId,started:()=>started,check},operation),
    async observeQuote(evidence:VideoQuoteEvidence){
      if(evidence.monetaryStatus!=='observed'||evidence.amount===null||evidence.currency!==authorization.currency
        ||spendAmount(evidence.amount)>spendAmount(authorization.max_request_amount))fail('FISSION_SPEND_VIDEO_QUOTE_UNAUTHORIZED');
      if(evidence.request.model!==scope.config.model||evidence.request.duration_seconds!==scope.seconds)fail('FISSION_SPEND_VIDEO_QUOTE_CHANGED');
      quote=evidence;
    },
    async start(){
      if(started)fail('FISSION_SPEND_ALREADY_DISPATCHED');
      if(!quote)fail('FISSION_SPEND_VIDEO_QUOTE_REQUIRED');
      await check();
      const held=await reserveFissionSpend({workspaceId:scope.workspaceId,taskId:scope.taskId,requestKey,stage:'video',binding,
        amount:authorization.max_request_amount,currency:authorization.currency,costBasisSha256:authorization.cost_basis_sha256,supplierAccountSha256:authorization.supplier_account_sha256});
      commitmentId=held.id;
      await startShotSubmission(scope.attemptId,async client=>{
        await check(client);
        await startFissionSpendDispatch({workspaceId:scope.workspaceId,taskId:scope.taskId,id:held.id},client);
      });
      started=true;
    },
    async identify(id:string){
      if(!started||!commitmentId)fail('FISSION_SPEND_VIDEO_DISPATCH_BOUNDARY_MISSING');
      try{await identifyFissionSpendRequest({workspaceId:scope.workspaceId,taskId:scope.taskId,id:commitmentId,providerRequestId:id});}
      catch{await markFissionSpendUnknown({workspaceId:scope.workspaceId,taskId:scope.taskId,id:commitmentId});}
    },
    async failed(){if(started&&commitmentId)await markFissionSpendUnknown({workspaceId:scope.workspaceId,taskId:scope.taskId,id:commitmentId});},
  };
}
