import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { HttpError } from '../../infrastructure/http.js';
import { query } from '../../infrastructure/postgres.js';
import { getEnterpriseCapabilityConfig } from '../../infrastructure/ai-providers/enterprise-config.js';
import {speechConfig} from '../../infrastructure/ai-providers/speech.js';
import {speechExecutionFingerprint} from '../../infrastructure/original-speech.js';

export type BillingUser = { id: string; workspaceId: string };
export type TaskSpecification = {
  type: string; parameters?: Record<string, unknown>; productId?: string; videoId?: string;
  inputAssetId?: string; provider?: string; model?: string; promptVersion?: string;
};
export type BillingAccount = {
  organizationId: string; ownerUserId: string; planCode: string; planName: string;
  subscriptionUntil: string; status: string; concurrencyLimit: number; taskTypes: string[];
};

export function specification(input: TaskSpecification) {
  return { type: input.type, productId: input.productId || null, videoId: input.videoId || null,
    inputAssetId: input.inputAssetId || null, parameters: input.parameters ?? {},
    provider: input.provider || null, model: input.model || null, promptVersion: input.promptVersion || null };
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export function specificationFingerprint(input: TaskSpecification) {
  return createHash('sha256').update(canonical(specification(input))).digest('hex');
}

async function quoteFingerprint(client: PoolClient, input: TaskSpecification,workspaceId:string) {
  const fingerprint = specificationFingerprint(input);
  if (!['product-video', 'batch-fission'].includes(input.type) || input.parameters?.renderMode !== 'ai-original') return fingerprint;
  const row = await getEnterpriseCapabilityConfig(workspaceId,'video_generation',client);
  if(input.parameters?.speechFingerprint && input.parameters.speechFingerprint!==speechExecutionFingerprint(await speechConfig(workspaceId,'speech'))) {
    throw new HttpError(409,'BILLING_SPEECH_CHANGED','配音模型或音色已变化，请重新确认脚本并报价');
  }
  // Dedicated model/endpoint changes must be re-confirmed between quote and reservation.
  return row ? createHash('sha256').update(canonical({ fingerprint, source: row.identity.sourceConfigId,
    revision:row.identity.sourceRevision, url: row.baseUrl, model: row.model })).digest('hex') : fingerprint;
}
export function pricingUnits(input: TaskSpecification) {
  const parameters = input.parameters ?? {};
  const count = input.type === 'batch-fission' ? Number(parameters.count ?? 1) : 1;
  const original = parameters.renderMode === 'ai-original';
  if (!Number.isSafeInteger(count) || count < 1 || (!original && count > 20)) throw new HttpError(400, 'BILLING_COUNT_INVALID', original ? '生成数量须为正整数' : '生成数量需为 1 至 20 的整数');
  if (input.type === 'frame-analysis' || input.type === 'storyboard') return { service: input.type, units: 1, multiplier: 1 };
  if (!['product-video', 'batch-fission'].includes(input.type)) throw new HttpError(400, 'BILLING_SERVICE_UNAVAILABLE', '该服务尚未开放计费');
  const duration = Number(parameters.durationSeconds ?? 30);
  if (original && (!Number.isInteger(duration) || duration < 1 || duration > 180)) throw new HttpError(400, 'BILLING_DURATION_INVALID');
  return { service: original ? 'video-original' : 'video-remix', units: count, multiplier: original ? Math.ceil(duration / 5) : 1 };
}

export async function accountForWorkspace(client: PoolClient, workspaceId: string, lock = false) {
  const result = await client.query<BillingAccount>(`SELECT a.organization_id AS "organizationId",a.owner_user_id AS "ownerUserId",
    p.code AS "planCode",p.name AS "planName",a.subscription_until AS "subscriptionUntil",a.status,
    p.concurrency_limit AS "concurrencyLimit",p.task_types AS "taskTypes"
    FROM workspaces w JOIN billing_accounts a ON a.organization_id=w.organization_id
    JOIN billing_plans p ON p.code='all_features'
    WHERE w.id=$1 ${lock ? 'FOR UPDATE OF a' : ''}`, [workspaceId]);
  return result.rows[0] ?? null;
}
export function requireActive(account: BillingAccount) {
  requireAccountEnabled(account);
  if (!Number.isFinite(new Date(account.subscriptionUntil).getTime()) || new Date(account.subscriptionUntil).getTime() <= Date.now()) throw new HttpError(403, 'SUBSCRIPTION_EXPIRED', '企业订阅已到期，请续费后使用全部功能');
}
export function requireAccountEnabled(account: BillingAccount) {
  if (account.status !== 'active') throw new HttpError(403, 'BILLING_SUSPENDED', '计费账户已停用，请联系平台');
}
export async function isPlatformBillingOperator(userId: string) {
  return Boolean((await query('SELECT 1 FROM platform_billing_operators WHERE user_id=$1', [userId]))?.rowCount);
}
export async function requirePlatformBillingOperator(userId: string) {
  if (!await isPlatformBillingOperator(userId)) throw new HttpError(403, 'PLATFORM_BILLING_FORBIDDEN', '需要独立的平台计费管理员授权');
}
export function requireOwner(account: BillingAccount, userId: string) {
  if (account.ownerUserId !== userId) throw new HttpError(403, 'BILLING_OWNER_REQUIRED', '仅企业订阅负责人可购买和续费');
}

export async function createQuote(client: PoolClient, user: BillingUser, input: TaskSpecification) {
  const account = await accountForWorkspace(client, user.workspaceId);
  const price=pricingUnits(input);
  if(price.units>2_147_483_647)throw new HttpError(400,'BILLING_AMOUNT_TOO_LARGE','本次任务数量过大，请分批提交');
  if (await freeGenerationAccess(client, user, account)) {
    return { required: false as const };
  }
  if (!account) {
    throw new HttpError(403, 'BILLING_ACCOUNT_REQUIRED', '请联系平台开通企业订阅');
  }
  requireActive(account);
  const breakdown={mode:'subscription',platformCharge:0,upstreamBilling:'enterprise-key',speechBilling:input.parameters?.audioMode==='model-native'?'model-native-no-tts':'included-quota'};
  const result = await client.query(`INSERT INTO billing_quotes(organization_id,workspace_id,user_id,specification,fingerprint,
    service,rate_version,unit_credits,units,max_credits,cost_breakdown) VALUES($1,$2,$3,$4::jsonb,$5,$6,0,0,$8,0,$7::jsonb)
    RETURNING id,"max_credits" AS "maxCredits",unit_credits AS "unitCredits",units,expires_at AS "expiresAt",rate_version AS "rateVersion",cost_breakdown AS "costBreakdown"`,
  [account.organizationId, user.workspaceId, user.id, JSON.stringify(specification(input)), await quoteFingerprint(client, input,user.workspaceId), input.type,JSON.stringify(breakdown),price.units]);
  const names:Record<string,string>={'frame-analysis':'视频分析',storyboard:'文案分镜','product-video':'视频生成','batch-fission':'批量裂变'};
  return { ...result.rows[0], required: true as const, serviceName: names[input.type]??input.type, available: 0, subscriptionUntil:account.subscriptionUntil };
}

export async function reserveTask(client: PoolClient, user: BillingUser, taskId: string, input: TaskSpecification, quoteId?: string) {
  const account = await accountForWorkspace(client, user.workspaceId, true);
  if (await freeGenerationAccess(client, user, account)) {
    return false;
  }
  if (!account) {
    throw new HttpError(403, 'BILLING_ACCOUNT_REQUIRED', '请联系平台开通企业订阅');
  }
  requireActive(account);
  if (!quoteId) throw new HttpError(402, 'BILLING_QUOTE_REQUIRED', '请先确认本次任务使用企业订阅与 API Key');
  const quote = (await client.query<{ id: string; fingerprint: string; maxCredits: number; expiresAt: string; costBreakdown: {mode?:string}|null }>(`SELECT id,fingerprint,max_credits AS "maxCredits",expires_at AS "expiresAt",cost_breakdown AS "costBreakdown"
    FROM billing_quotes WHERE id=$1 AND organization_id=$2 AND workspace_id=$3 AND user_id=$4 FOR UPDATE`,
  [quoteId, account.organizationId, user.workspaceId, user.id])).rows[0];
  if (!quote || new Date(quote.expiresAt).getTime() <= Date.now()) throw new HttpError(409, 'BILLING_QUOTE_EXPIRED', '确认记录已失效，请重新确认');
  if (quote.costBreakdown?.mode !== 'subscription') throw new HttpError(409, 'BILLING_QUOTE_RECONFIRM_REQUIRED', '请重新确认企业订阅使用方式');
  if (quote.fingerprint !== await quoteFingerprint(client, input,user.workspaceId)) throw new HttpError(409, 'BILLING_QUOTE_MISMATCH', '任务规格或企业视频配置已变化，请重新确认');
  if ((await client.query('SELECT 1 FROM subscription_task_confirmations WHERE quote_id=$1 UNION ALL SELECT 1 FROM billing_reservations WHERE quote_id=$1', [quoteId])).rowCount) throw new HttpError(409, 'BILLING_QUOTE_USED', '确认记录已使用，请重新确认');
  await requireSubscriptionConcurrency(client,account,taskId);
  await client.query(`INSERT INTO subscription_task_confirmations(organization_id,workspace_id,user_id,task_id,quote_id)
    VALUES($1,$2,$3,$4,$5)`, [account.organizationId,user.workspaceId,user.id,taskId,quoteId]);
  return true;
}

// The caller holds the enterprise account lock, including when resuming a batch.
export async function requireSubscriptionConcurrency(client:PoolClient,account:BillingAccount,taskId:string) {
  const batch = (await client.query('SELECT batch_id FROM fission_batch_tasks WHERE task_id=$1', [taskId])).rows[0];
  const active = await client.query(`SELECT count(DISTINCT COALESCE(bt.batch_id,t.id))::int AS count
    FROM generation_tasks t JOIN workspaces w ON w.id=t.workspace_id LEFT JOIN fission_batch_tasks bt ON bt.task_id=t.id
    WHERE w.organization_id=$1 AND t.status IN ('queued','running') AND t.id<>$3
    AND ($2::uuid IS NULL OR bt.batch_id IS DISTINCT FROM $2)`,
    [account.organizationId, batch?.batch_id ?? null,taskId]);
  if (active.rows[0].count >= account.concurrencyLimit) throw new HttpError(429, 'PLAN_CONCURRENCY_EXCEEDED', '当前并发任务已达安全上限');
}

export async function freeGenerationAccess(client: PoolClient, user: BillingUser, _account: BillingAccount | null) {
  const membership = (await client.query(`SELECT m.role FROM memberships m JOIN platform_administrators a ON a.user_id=m.user_id
    JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id
    WHERE m.user_id=$1 AND m.workspace_id=$2 AND m.status='active' AND m.role='platform_admin' AND o.status='active'`, [user.id, user.workspaceId])).rows[0];
  return membership?.role === 'platform_admin';
}

export async function requireTaskFunding(client: PoolClient, taskId: string, workspaceId: string) {
  const task=(await client.query('SELECT created_by FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[taskId,workspaceId])).rows[0];
  if(!task?.created_by)throw new HttpError(402,'BILLING_QUOTE_REQUIRED','历史任务缺少确认信息，请重新提交');
  const user={id:task.created_by,workspaceId},account=await accountForWorkspace(client,workspaceId,true);
  if(await freeGenerationAccess(client,user,account))return;
  if(!account)throw new HttpError(403,'BILLING_ACCOUNT_REQUIRED','请先开通企业订阅');
  requireActive(account);
  const funded=(await client.query("SELECT 1 FROM subscription_task_confirmations WHERE task_id=$1 AND workspace_id=$2 AND organization_id=$3 FOR UPDATE",[taskId,workspaceId,account.organizationId])).rowCount;
  if(!funded)throw new HttpError(402,'BILLING_QUOTE_REQUIRED','任务缺少企业订阅确认，请重新确认后提交');
}

export function isSubscriptionProduct(product:{credits:number;planCode:string|null;durationDays:number}) {
  return product.credits===0 && product.planCode==='all_features' && Number.isInteger(product.durationDays) && product.durationDays>0 && product.durationDays<=366;
}

// Caller locks the order and marks delivery in this transaction, so replay never extends twice.
export async function deliverOrder(client:PoolClient,order:{id:string;organization_id:string;workspace_id:string;snapshot:{credits:number;planCode:string|null;durationDays:number;name:string}},actorId:string|null,note:string) {
  const snapshot=order.snapshot;
  if(isSubscriptionProduct(snapshot)) {
    const result=await client.query(`UPDATE billing_accounts SET plan_code='all_features',subscription_until=GREATEST(subscription_until,now())+($2*interval '1 day')
      WHERE organization_id=$1 RETURNING organization_id`,[order.organization_id,snapshot.durationDays]);
    if(!result.rowCount)throw new HttpError(404,'BILLING_ACCOUNT_REQUIRED');
    return;
  }
  // Previously paid legacy orders retain their contracted delivery and refund trail.
  if(!Number.isSafeInteger(snapshot.credits)||snapshot.credits<=0)throw new HttpError(409,'BILLING_PRODUCT_INVALID','订单内容无效，请平台核对后恢复开通');
  if(snapshot.credits>0)await grantCredits(client,{organizationId:order.organization_id,workspaceId:order.workspace_id,actorId,
    credits:snapshot.credits,kind:'paid',key:`order:${order.id}`,note});
  if(snapshot.planCode)await client.query(`UPDATE billing_accounts SET plan_code='all_features',subscription_until=GREATEST(subscription_until,now())+($2*interval '1 day') WHERE organization_id=$1`,[order.organization_id,snapshot.durationDays]);
}

export async function grantCredits(client: PoolClient, input: { organizationId: string; workspaceId: string; actorId: string | null;
  credits: number; kind: 'paid' | 'gift'; key: string; note: string }) {
  await client.query('SELECT 1 FROM billing_accounts WHERE organization_id=$1 FOR UPDATE', [input.organizationId]);
  const inserted = await client.query(`INSERT INTO billing_grants(organization_id,kind,available,total,source_key)
    VALUES($1,$2,$3,$3,$4) ON CONFLICT(organization_id,source_key) DO NOTHING RETURNING id`, [input.organizationId, input.kind, input.credits, input.key]);
  if (!inserted.rowCount) return false;
  await client.query(`INSERT INTO billing_ledger(organization_id,workspace_id,actor_id,entry_type,available_delta,reference_key,note)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [input.organizationId, input.workspaceId, input.actorId, input.kind, input.credits, input.key, input.note]);
  return true;
}
