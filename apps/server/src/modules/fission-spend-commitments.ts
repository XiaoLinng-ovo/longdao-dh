import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withTransaction } from '../infrastructure/postgres.js';
import { HttpError,writerRoles } from '../infrastructure/http.js';
import { spendAmount, spendAggregateAmount, spendAmountText } from '../infrastructure/fission-spend-money.js';
import { lockOutputTask } from './output-candidate-repository.js';

export const fissionSpendStages = ['reference-asr','reference-ocr','reference-lookup','reference-review','reference-visual','reference-narrative','concept','script','audit','video','speech','output-review'] as const;
type Scope = { workspaceId: string; taskId: string };
type Stage = typeof fissionSpendStages[number];
const fail = (code: string): never => { throw new HttpError(409,code,'费用授权、凭据或状态不满足要求，未追加模型请求'); };
const digest = (value: unknown) => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function amount(value: unknown) { try { return spendAmount(value); } catch { return fail('FISSION_SPEND_AMOUNT_INVALID'); } }
function currency(value: string) { if (value.length !== 3 || !/^[A-Z]{3}$/.test(value)) fail('FISSION_SPEND_CURRENCY_INVALID'); }
function requestId(value: string) { if (value.length < 6 || value.length > 128 || !/^[a-zA-Z0-9_:-]+$/.test(value) || /^sk[-_]/i.test(value)) fail('FISSION_SPEND_REQUEST_ID_INVALID'); }

async function administrator(c: PoolClient, workspaceId: string, actorId: string, allowSuspended = false) {
  const row = (await c.query("SELECT w.organization_id FROM workspaces w JOIN organizations o ON o.id=w.organization_id AND (o.status='active' OR $3::boolean) JOIN memberships m ON m.workspace_id=w.id AND m.user_id=$2 AND m.status='active' JOIN users u ON u.id=m.user_id AND u.lifecycle_status='active' AND NOT EXISTS(SELECT 1 FROM user_access_policies p WHERE p.user_id=u.id AND (p.status<>'active' OR NOT p.can_use_platform)) WHERE w.id=$1 AND (m.role='tenant_admin' OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id)) FOR SHARE OF w,o,m,u",[workspaceId,actorId,allowSuspended])).rows[0];
  if (!row) throw new HttpError(403,'FISSION_SPEND_ADMIN_REQUIRED');
  return row.organization_id as string;
}

async function activeOrganization(c: PoolClient, scope: Scope) {
  if (!(await c.query("SELECT 1 FROM workspaces w JOIN organizations o ON o.id=w.organization_id WHERE w.id=$1 AND o.status='active' FOR SHARE OF o",[scope.workspaceId])).rowCount)
    fail('FISSION_SPEND_ENTERPRISE_INACTIVE');
}

/** Internal authorization API only. No route, automatic enrollment, or supplier price assertion. */
export async function authorizeFissionSpendAccount(input: { workspaceId: string; actorId: string; currency: string; limit: string; validUntil: string; expectedRevision: number; evidenceSha256: string; enabled: boolean }) {
  currency(input.currency); const limit=spendAmountText(amount(input.limit));
  if (!digest(input.evidenceSha256) || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 0
    || !Number.isFinite(Date.parse(input.validUntil)) || (input.enabled && Date.parse(input.validUntil)<=Date.now())) fail('FISSION_SPEND_AUTHORIZATION_INVALID');
  return withTransaction(async c => {
    const organization=await administrator(c,input.workspaceId,input.actorId);
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['fission-spend:'+organization+':'+input.currency]);
    const old=(await c.query('SELECT id,revision FROM fission_spend_accounts WHERE organization_id=$1 AND currency=$2 FOR UPDATE',[organization,input.currency])).rows[0];
    if ((old?.revision??0)!==input.expectedRevision) fail('FISSION_SPEND_AUTHORIZATION_CHANGED');
    const row=(await c.query('INSERT INTO fission_spend_accounts(organization_id,currency,limit_amount,accept_reservations,valid_until,authorization_ref_sha256) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(organization_id,currency) DO UPDATE SET limit_amount=EXCLUDED.limit_amount,accept_reservations=EXCLUDED.accept_reservations,valid_until=EXCLUDED.valid_until,authorization_ref_sha256=EXCLUDED.authorization_ref_sha256,revision=fission_spend_accounts.revision+1 RETURNING id,revision',[organization,input.currency,limit,input.enabled,input.validUntil,input.evidenceSha256])).rows[0];
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,'fission.spend.authorize','organization',$3,'success',$4::jsonb)",[input.workspaceId,input.actorId,organization,JSON.stringify({accountId:row.id,revision:row.revision,currency:input.currency,limit,validUntil:input.validUntil,enabled:input.enabled,evidenceSha256:input.evidenceSha256})]);
    return {id:String(row.id),revision:Number(row.revision)};
  });
}

export async function authorizeFissionTaskBudget(input: Scope & { actorId: string; accountId: string; limit: string; evidenceSha256: string }) {
  const limit=spendAmountText(amount(input.limit)); if (!digest(input.evidenceSha256)) fail('FISSION_SPEND_AUTHORIZATION_INVALID');
  return withTransaction(async c => {
    const organization=await administrator(c,input.workspaceId,input.actorId);
    const task=(await c.query('SELECT status FROM generation_tasks WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[input.workspaceId,input.taskId])).rows[0];
    if (!task || !['queued','running'].includes(task.status)) fail('FISSION_SPEND_TASK_UNAVAILABLE');
    const account=(await c.query('SELECT * FROM fission_spend_accounts WHERE id=$1 AND organization_id=$2 FOR UPDATE',[input.accountId,organization])).rows[0];
    if (!account || !account.accept_reservations || new Date(account.valid_until).getTime()<=Date.now() || amount(limit)>amount(account.limit_amount)) fail('FISSION_SPEND_ACCOUNT_UNAVAILABLE');
    const old=(await c.query('SELECT * FROM fission_spend_budgets WHERE root_task_id=$1',[input.taskId])).rows[0];
    if (old) {
      if (old.account_id!==input.accountId || amount(old.limit_amount)!==amount(limit) || old.authorization_ref_sha256!==input.evidenceSha256) fail('FISSION_SPEND_TASK_AUTHORIZATION_CHANGED');
      return String(old.id);
    }
    const row=(await c.query('INSERT INTO fission_spend_budgets(workspace_id,account_id,root_task_id,limit_amount,authorization_ref_sha256) VALUES($1,$2,$3,$4,$5) RETURNING id',[input.workspaceId,input.accountId,input.taskId,limit,input.evidenceSha256])).rows[0];
    await c.query('INSERT INTO fission_spend_task_links(workspace_id,task_id,budget_id) VALUES($1,$2,$3)',[input.workspaceId,input.taskId,row.id]);
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,'fission.spend.task-authorize','generation_task',$3,'success',$4::jsonb)",[input.workspaceId,input.actorId,input.taskId,JSON.stringify({budgetId:row.id,accountId:input.accountId,limit,evidenceSha256:input.evidenceSha256})]);
    return String(row.id);
  });
}

/** Explicit recovery shares the original allowance; it must never mint a second budget. */
type RecoveryInput={workspaceId:string;fromTaskId:string;toTaskId:string;actorId:string};
export async function linkFissionSpendRecovery(input:RecoveryInput) {
  return withTransaction(async c => {
    await administrator(c,input.workspaceId,input.actorId);
    return linkRecovery(c,input,false);
  });
}

/** Preserve an existing grant during the real retry transaction, without granting any new money. */
export async function inheritFissionSpendRecovery(c:PoolClient,input:RecoveryInput) {
  if(!(await c.query('SELECT 1 FROM fission_spend_task_links WHERE workspace_id=$1 AND task_id=$2',[input.workspaceId,input.fromTaskId])).rowCount)return null;
  const actor=(await c.query("SELECT (m.role='tenant_admin' OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id)) AS admin FROM workspaces w JOIN organizations o ON o.id=w.organization_id AND o.status='active' JOIN memberships m ON m.workspace_id=w.id AND m.user_id=$2 AND m.status='active' JOIN users u ON u.id=m.user_id AND u.lifecycle_status='active' AND NOT EXISTS(SELECT 1 FROM user_access_policies p WHERE p.user_id=u.id AND (p.status<>'active' OR NOT p.can_use_platform)) WHERE w.id=$1 AND m.role=ANY($3::text[]) AND (m.role<>'platform_admin' OR EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id)) FOR SHARE OF w,o,m,u",[input.workspaceId,input.actorId,writerRoles])).rows[0];
  if(!actor)throw new HttpError(403,'FISSION_SPEND_RECOVERY_ACTOR_REQUIRED');
  return linkRecovery(c,input,true,actor.admin===true);
}

async function linkRecovery(c:PoolClient,input:RecoveryInput,inheritedAuthorization:boolean,actorIsAdmin=true) {
    const tasks=(await c.query('SELECT id,status,created_by,input_snapshot FROM generation_tasks WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[input.workspaceId,[input.fromTaskId,input.toTaskId]])).rows;
    const from=tasks.find(t=>t.id===input.fromTaskId),to=tasks.find(t=>t.id===input.toTaskId);
    if (!from||!to||!['failed','cancelled'].includes(from.status)||to.status!=='queued'||from.created_by!==to.created_by||JSON.stringify(from.input_snapshot)!==JSON.stringify(to.input_snapshot)) fail('FISSION_SPEND_RECOVERY_CHANGED');
    if(inheritedAuthorization&&(from.input_snapshot===null||from.created_by!==input.actorId&&!actorIsAdmin))fail('FISSION_SPEND_RECOVERY_CHANGED');
    const {budget}=await lockBudget(c,{workspaceId:input.workspaceId,taskId:input.fromTaskId});
    const old=(await c.query('SELECT budget_id FROM fission_spend_task_links WHERE workspace_id=$1 AND task_id=$2',[input.workspaceId,input.toTaskId])).rows[0];
    if (old) { if (old.budget_id!==budget.id) fail('FISSION_SPEND_RECOVERY_CHANGED'); return String(budget.id); }
    await c.query('INSERT INTO fission_spend_task_links(workspace_id,task_id,budget_id) VALUES($1,$2,$3)',[input.workspaceId,input.toTaskId,budget.id]);
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,'fission.spend.recovery-link','generation_task',$3,'success',$4::jsonb)",[input.workspaceId,input.actorId,input.toTaskId,JSON.stringify({fromTaskId:input.fromTaskId,budgetId:budget.id,inheritedAuthorization})]);
    return String(budget.id);
}

// Lock order: task -> shared enterprise account -> immutable task budget -> commitment.
async function lockBudget(c: PoolClient, scope: Scope) {
  const row=(await c.query('SELECT b.*,a.organization_id FROM fission_spend_task_links l JOIN fission_spend_budgets b ON b.id=l.budget_id AND b.workspace_id=l.workspace_id JOIN fission_spend_accounts a ON a.id=b.account_id JOIN workspaces w ON w.id=l.workspace_id AND w.organization_id=a.organization_id WHERE l.workspace_id=$1 AND l.task_id=$2',[scope.workspaceId,scope.taskId])).rows[0];
  if (!row) return fail('FISSION_SPEND_BUDGET_REQUIRED');
  const account=(await c.query('SELECT * FROM fission_spend_accounts WHERE id=$1 FOR UPDATE',[row.account_id])).rows[0];
  return {budget:row,account};
}
async function occupied(c: PoolClient, budgetId: string, accountId: string) {
  const row=(await c.query("SELECT coalesce(sum(CASE WHEN status='settled' THEN settled_amount WHEN status<>'released' THEN reserved_amount ELSE 0 END),0)::text AS enterprise,coalesce(sum(CASE WHEN budget_id=$1 THEN CASE WHEN status='settled' THEN settled_amount WHEN status<>'released' THEN reserved_amount ELSE 0 END ELSE 0 END),0)::text AS task FROM fission_spend_commitments WHERE account_id=$2",[budgetId,accountId])).rows[0];
  return {enterprise:spendAggregateAmount(row.enterprise),task:spendAggregateAmount(row.task)};
}
async function event(c: PoolClient, id: string, type: string, evidence?: string) {
  await c.query('INSERT INTO fission_spend_events(commitment_id,event_type,evidence_sha256) VALUES($1,$2,$3)',[id,type,evidence??null]);
}

export async function reserveFissionSpend(input: Scope & { requestKey: string; stage: Stage; binding: string; amount: string; currency: string; costBasisSha256: string; supplierAccountSha256: string }) {
  const units=amount(input.amount); currency(input.currency);
  if (!digest(input.binding)||!digest(input.costBasisSha256)||!digest(input.supplierAccountSha256)||!fissionSpendStages.includes(input.stage)) fail('FISSION_SPEND_REQUEST_INVALID');
  return withTransaction(async c => {
    const token=await lockOutputTask(c,input.workspaceId,input.taskId);
    await activeOrganization(c,input);
    const {budget,account}=await lockBudget(c,input);
    if (account.currency!==input.currency) fail('FISSION_SPEND_CURRENCY_CHANGED');
    const old=(await c.query('SELECT * FROM fission_spend_commitments WHERE budget_id=$1 AND request_key=$2 FOR UPDATE',[budget.id,input.requestKey])).rows[0];
    if (old) {
      if (old.binding!==input.binding||old.stage!==input.stage||old.cost_basis_sha256!==input.costBasisSha256||old.supplier_account_sha256!==input.supplierAccountSha256||amount(old.reserved_amount)!==units) fail('FISSION_SPEND_REQUEST_CHANGED');
      if (old.task_id!==input.taskId) fail('FISSION_SPEND_INHERITED_REQUEST');
      if (old.status==='held' && old.owner_token!==token) {
        await c.query('UPDATE fission_spend_commitments SET owner_token=$2,updated_at=now() WHERE id=$1',[old.id,token]);
        await event(c,old.id,'owner-replaced');
      }
      return {id:String(old.id),status:String(old.status),reused:true};
    }
    if (!account.accept_reservations||new Date(account.valid_until).getTime()<=Date.now()) fail('FISSION_SPEND_ACCOUNT_UNAVAILABLE');
    const used=await occupied(c,budget.id,account.id);
    if (used.enterprise+units>amount(account.limit_amount)) fail('FISSION_SPEND_ENTERPRISE_EXHAUSTED');
    if (used.task+units>amount(budget.limit_amount)) fail('FISSION_SPEND_TASK_EXHAUSTED');
    const row=(await c.query('INSERT INTO fission_spend_commitments(budget_id,account_id,organization_id,task_id,request_key,stage,binding,cost_basis_sha256,supplier_account_sha256,reserved_amount,owner_token) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id',[budget.id,account.id,account.organization_id,input.taskId,input.requestKey,input.stage,input.binding,input.costBasisSha256,input.supplierAccountSha256,spendAmountText(units),token])).rows[0];
    await event(c,row.id,'reserved',input.costBasisSha256);
    return {id:String(row.id),status:'held',reused:false};
  });
}

async function ownedCommitment(c: PoolClient, input: Scope & { id: string }, requireActive = false) {
  const token=await lockOutputTask(c,input.workspaceId,input.taskId);
  if (requireActive) await activeOrganization(c,input);
  const {budget,account}=await lockBudget(c,input);
  const row=(await c.query('SELECT * FROM fission_spend_commitments WHERE id=$1 AND budget_id=$2 AND task_id=$3 FOR UPDATE',[input.id,budget.id,input.taskId])).rows[0];
  if (!row||row.owner_token!==token) fail('FISSION_SPEND_OWNER_CHANGED');
  return {row,budget,account};
}

export async function startFissionSpendDispatch(input: Scope & { id: string },client?:PoolClient) {
  const start=async(c:PoolClient)=>{
    await assertQualityDispatchAllowed(input.workspaceId,input.taskId,c);
    const {row,budget,account}=await ownedCommitment(c,input,true);
    if (row.status!=='held') fail('FISSION_SPEND_ALREADY_DISPATCHED');
    if (!account.accept_reservations||new Date(account.valid_until).getTime()<=Date.now()) fail('FISSION_SPEND_ACCOUNT_UNAVAILABLE');
    const used=await occupied(c,budget.id,account.id);
    if (used.enterprise>amount(account.limit_amount)||used.task>amount(budget.limit_amount)) fail('FISSION_SPEND_AUTHORIZATION_REDUCED');
    await c.query("UPDATE fission_spend_commitments SET status='dispatching',updated_at=now() WHERE id=$1",[input.id]);
    await event(c,input.id,'dispatching');
  };
  if(client)await start(client);else await withTransaction(start);
}

export async function identifyFissionSpendRequest(input: Scope & { id: string; providerRequestId: string }) {
  requestId(input.providerRequestId);
  await withTransaction(async c => {
    const {row}=await ownedCommitment(c,input);
    if (!['dispatching','unknown-execution'].includes(row.status)) fail('FISSION_SPEND_TRANSITION_INVALID');
    if (row.provider_request_id) { if (row.provider_request_id!==input.providerRequestId) fail('FISSION_SPEND_REQUEST_CHANGED'); return; }
    await c.query('UPDATE fission_spend_commitments SET provider_request_id=$2,updated_at=now() WHERE id=$1',[input.id,input.providerRequestId]);
    await event(c,input.id,'request-identified');
  });
}

/** Conservative even after cancellation: never frees an uncertain upstream request. */
export async function markFissionSpendUnknown(input: Scope & { id: string }) {
  await withTransaction(async c => {
    const {budget}=await lockBudget(c,input);
    const row=(await c.query('SELECT * FROM fission_spend_commitments WHERE id=$1 AND budget_id=$2 AND task_id=$3 FOR UPDATE',[input.id,budget.id,input.taskId])).rows[0];
    if (!row || row.task_id!==input.taskId) fail('FISSION_SPEND_REQUEST_MISSING');
    if (row.status==='unknown-execution'||row.status==='settled') return;
    if (row.status!=='dispatching') fail('FISSION_SPEND_TRANSITION_INVALID');
    await c.query("UPDATE fission_spend_commitments SET status='unknown-execution',updated_at=now() WHERE id=$1",[input.id]);
    await event(c,input.id,'unknown-execution');
  });
}

export async function releaseUnsubmittedFissionSpend(input: Scope & { id: string; evidenceSha256: string }) {
  if (!digest(input.evidenceSha256)) fail('FISSION_SPEND_EVIDENCE_REQUIRED');
  await withTransaction(async c => {
    const {row}=await ownedCommitment(c,input);
    if (row.status!=='held') fail('FISSION_SPEND_RELEASE_FORBIDDEN');
    await c.query("UPDATE fission_spend_commitments SET status='released',settlement_fingerprint=$2,updated_at=now() WHERE id=$1",[input.id,hash(['unsubmitted',input.evidenceSha256])]);
    await event(c,input.id,'released',input.evidenceSha256);
  });
}

/** Cancellation can safely release only rows which never crossed the dispatch boundary. */
export async function releaseStoppedFissionSpend(input: Scope & { actorId: string; evidenceSha256: string }) {
  if (!digest(input.evidenceSha256)) fail('FISSION_SPEND_EVIDENCE_REQUIRED');
  return withTransaction(async c => {
    await administrator(c,input.workspaceId,input.actorId,true);
    const task=(await c.query('SELECT status FROM generation_tasks WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[input.workspaceId,input.taskId])).rows[0];
    if (!task||!['failed','cancelled'].includes(task.status)) fail('FISSION_SPEND_TASK_NOT_STOPPED');
    const {budget}=await lockBudget(c,input);
    const rows=(await c.query("SELECT id FROM fission_spend_commitments WHERE budget_id=$1 AND task_id=$2 AND status='held' FOR UPDATE",[budget.id,input.taskId])).rows;
    for (const row of rows) {
      await c.query("UPDATE fission_spend_commitments SET status='released',settlement_fingerprint=$2,updated_at=now() WHERE id=$1",[row.id,hash(['stopped-unsubmitted',input.evidenceSha256])]);
      await event(c,row.id,'released',input.evidenceSha256);
    }
    return rows.length;
  });
}

export async function readFissionSpendBudget(input: Scope & { actorId: string }) {
  return withTransaction(async c => {
    await administrator(c,input.workspaceId,input.actorId,true);
    const {budget,account}=await lockBudget(c,input),used=await occupied(c,budget.id,account.id);
    const states=(await c.query('SELECT status,count(*)::int AS count FROM fission_spend_commitments WHERE budget_id=$1 GROUP BY status ORDER BY status',[budget.id])).rows;
    return {version:1,currency:String(account.currency),enterpriseLimit:String(account.limit_amount),taskLimit:String(budget.limit_amount),
      enterpriseOccupied:spendAmountText(used.enterprise),taskOccupied:spendAmountText(used.task),
      enterpriseRemaining:spendAmountText(used.enterprise>amount(account.limit_amount)?0n:amount(account.limit_amount)-used.enterprise),
      taskRemaining:spendAmountText(used.task>amount(budget.limit_amount)?0n:amount(budget.limit_amount)-used.task),
      states,authorizationEnabled:account.accept_reservations,authorizationExpired:new Date(account.valid_until).getTime()<=Date.now(),
      actualCeilingBreached:!!(await c.query('SELECT 1 FROM fission_spend_commitments WHERE budget_id=$1 AND ceiling_breached LIMIT 1',[budget.id])).rowCount,
      supplierCeilingVerified:false,settlementAuthenticity:'not-verified',completePipelineCost:false,budgetEnforcedAcrossPipeline:false};
  });
}

/** Independent reconciliation may finish after a task stops. Claims remain unverified source declarations. */
export async function reconcileFissionSpend(input: Scope & { id: string; actorId: string; providerRequestId: string; amount: string; currency: string; evidenceSha256: string }) {
  const settled=amount(input.amount); currency(input.currency); requestId(input.providerRequestId);
  if (!digest(input.evidenceSha256)) fail('FISSION_SPEND_EVIDENCE_REQUIRED');
  const fingerprint=hash([input.providerRequestId,spendAmountText(settled),input.currency,input.evidenceSha256]);
  return withTransaction(async c => {
    await administrator(c,input.workspaceId,input.actorId,true);
    const {budget,account}=await lockBudget(c,input);
    const row=(await c.query('SELECT * FROM fission_spend_commitments WHERE id=$1 AND budget_id=$2 FOR UPDATE',[input.id,budget.id])).rows[0];
    if (!row || row.task_id!==input.taskId) fail('FISSION_SPEND_REQUEST_MISSING');
    if (account.currency!==input.currency) fail('FISSION_SPEND_CURRENCY_CHANGED');
    if (row.status==='settled') {
      if (row.settlement_fingerprint!==fingerprint) fail('FISSION_SPEND_SETTLEMENT_CHANGED');
      return {reused:true,ceilingBreached:row.ceiling_breached};
    }
    if (!['dispatching','unknown-execution'].includes(row.status) || (row.provider_request_id&&row.provider_request_id!==input.providerRequestId)) fail('FISSION_SPEND_SETTLEMENT_FORBIDDEN');
    const breached=settled>amount(row.reserved_amount);
    await c.query("UPDATE fission_spend_commitments SET status='settled',settled_amount=$2,provider_request_id=$3,settlement_fingerprint=$4,ceiling_breached=$5,updated_at=now() WHERE id=$1",[input.id,spendAmountText(settled),input.providerRequestId,fingerprint,breached]);
    await event(c,input.id,'settled',input.evidenceSha256);
    await c.query("INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,result,details) VALUES($1,$2,'fission.spend.reconcile','generation_task',$3,'success',$4::jsonb)",[input.workspaceId,input.actorId,input.taskId,JSON.stringify({commitmentId:input.id,evidenceSha256:input.evidenceSha256,ceilingBreached:breached})]);
    return {reused:false,ceilingBreached:breached};
  });
}
import { assertQualityDispatchAllowed } from '../infrastructure/quality-resilience-dispatch.js';
