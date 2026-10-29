import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { HttpError } from '../../infrastructure/http.js';
import { query } from '../../infrastructure/postgres.js';
import { requireTrialAllowance, videoTrialUsage } from '../video-trial.js';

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
    a.plan_code AS "planCode",p.name AS "planName",a.subscription_until AS "subscriptionUntil",a.status,
    p.concurrency_limit AS "concurrencyLimit",p.task_types AS "taskTypes"
    FROM workspaces w JOIN billing_accounts a ON a.organization_id=w.organization_id
    JOIN billing_plans p ON p.code=a.plan_code WHERE w.id=$1 ${lock ? 'FOR UPDATE OF a' : ''}`, [workspaceId]);
  return result.rows[0] ?? null;
}
export function requireActive(account: BillingAccount) {
  if (account.status !== 'active') throw new HttpError(403, 'BILLING_SUSPENDED', '计费账户已停用，请联系平台');
  if (new Date(account.subscriptionUntil).getTime() <= Date.now()) throw new HttpError(402, 'SUBSCRIPTION_EXPIRED', '套餐已到期，请先续费；已有额度仍保留');
}
export function billingRequired() { return process.env.BILLING_REQUIRE_ACCOUNT === 'true' || process.env.NODE_ENV === 'production'; }
export async function isPlatformBillingOperator(userId: string) {
  return Boolean((await query('SELECT 1 FROM platform_billing_operators WHERE user_id=$1', [userId]))?.rowCount);
}
export async function requirePlatformBillingOperator(userId: string) {
  if (!await isPlatformBillingOperator(userId)) throw new HttpError(403, 'PLATFORM_BILLING_FORBIDDEN', '需要独立的平台计费管理员授权');
}
export function requireOwner(account: BillingAccount, userId: string) {
  if (account.ownerUserId !== userId) throw new HttpError(403, 'BILLING_OWNER_REQUIRED', '仅客户所有者可购买套餐和用量包');
}

export async function createQuote(client: PoolClient, user: BillingUser, input: TaskSpecification) {
  const account = await accountForWorkspace(client, user.workspaceId);
  const allowance = await videoTrialUsage(client, user.id, user.workspaceId);
  const price = pricingUnits(input);
  if (['product-video', 'batch-fission'].includes(input.type)) requireTrialAllowance(allowance, price.units);
  if (await freeGenerationAccess(client, user, account)) {
    requireTrialAllowance(allowance);
    return { required: false as const };
  }
  if (!account) {
    if (billingRequired()) throw new HttpError(403, 'BILLING_ACCOUNT_REQUIRED', '请联系平台开通客户账户');
    return { required: false as const };
  }
  requireActive(account);
  if (!account.taskTypes.includes(input.type)) throw new HttpError(403, 'PLAN_SERVICE_DENIED', '当前套餐不包含该服务');
  const rate = (await client.query<{ credits: number; version: number; name: string }>('SELECT credits,version,name FROM billing_rates WHERE service=$1', [price.service])).rows[0];
  if (!rate) throw new HttpError(400, 'BILLING_RATE_MISSING');
  const unitCredits = rate.credits * price.multiplier;
  const maxCredits = unitCredits * price.units;
  // Billing columns use PostgreSQL integer; reject overflow before writing a quote.
  if (![unitCredits, price.units, maxCredits].every(value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647)) {
    throw new HttpError(400, 'BILLING_AMOUNT_TOO_LARGE', '本次生成总量超出计费范围，请分批提交');
  }
  const result = await client.query(`INSERT INTO billing_quotes(organization_id,workspace_id,user_id,specification,fingerprint,
    service,rate_version,unit_credits,units,max_credits) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10)
    RETURNING id,"max_credits" AS "maxCredits",unit_credits AS "unitCredits",units,expires_at AS "expiresAt",rate_version AS "rateVersion"`,
  [account.organizationId, user.workspaceId, user.id, JSON.stringify(specification(input)), specificationFingerprint(input), price.service, rate.version, unitCredits, price.units, maxCredits]);
  const balance = await client.query('SELECT COALESCE(sum(available),0)::int AS available FROM billing_grants WHERE organization_id=$1', [account.organizationId]);
  return { ...result.rows[0], required: true as const, serviceName: rate.name, available: balance.rows[0].available };
}

export async function reserveTask(client: PoolClient, user: BillingUser, taskId: string, input: TaskSpecification, quoteId?: string) {
  const account = await accountForWorkspace(client, user.workspaceId, true);
  if (await freeGenerationAccess(client, user, account)) {
    // Video slots were atomically reserved by the task insertion trigger.
    if (!['product-video', 'batch-fission'].includes(input.type)) requireTrialAllowance(await videoTrialUsage(client, user.id, user.workspaceId));
    return false;
  }
  if (!account) {
    if (billingRequired()) throw new HttpError(403, 'BILLING_ACCOUNT_REQUIRED', '请联系平台开通客户账户');
    return false;
  }
  requireActive(account);
  if (!account.taskTypes.includes(input.type)) throw new HttpError(403, 'PLAN_SERVICE_DENIED');
  if (!quoteId) throw new HttpError(402, 'BILLING_QUOTE_REQUIRED', '请先确认本次任务的最大算力消耗');
  const quote = (await client.query<{ id: string; fingerprint: string; maxCredits: number; expiresAt: string }>(`SELECT id,fingerprint,max_credits AS "maxCredits",expires_at AS "expiresAt"
    FROM billing_quotes WHERE id=$1 AND organization_id=$2 AND workspace_id=$3 AND user_id=$4 FOR UPDATE`,
  [quoteId, account.organizationId, user.workspaceId, user.id])).rows[0];
  if (!quote || new Date(quote.expiresAt).getTime() <= Date.now()) throw new HttpError(409, 'BILLING_QUOTE_EXPIRED', '报价已失效，请重新确认');
  if (quote.fingerprint !== specificationFingerprint(input)) throw new HttpError(409, 'BILLING_QUOTE_MISMATCH', '任务规格已变化，请重新报价');
  if ((await client.query('SELECT 1 FROM billing_reservations WHERE quote_id=$1', [quoteId])).rowCount) throw new HttpError(409, 'BILLING_QUOTE_USED', '报价已使用，请重新报价');
  const batch = (await client.query('SELECT batch_id FROM fission_batch_tasks WHERE task_id=$1', [taskId])).rows[0];
  const active = await client.query(`SELECT count(DISTINCT COALESCE(bt.batch_id,r.task_id))::int AS count
    FROM billing_reservations r LEFT JOIN fission_batch_tasks bt ON bt.task_id=r.task_id
    WHERE r.organization_id=$1 AND r.status='reserved' AND ($2::uuid IS NULL OR bt.batch_id IS DISTINCT FROM $2)`,
    [account.organizationId, batch?.batch_id ?? null]);
  if (active.rows[0].count >= account.concurrencyLimit) throw new HttpError(429, 'PLAN_CONCURRENCY_EXCEEDED', '当前套餐的进行中任务已达上限');
  const grants = await client.query<{ id: string; available: number }>(`SELECT id,available FROM billing_grants WHERE organization_id=$1 AND available>0
    ORDER BY (kind='gift') DESC,created_at,id FOR UPDATE`, [account.organizationId]);
  if (grants.rows.reduce((sum, g) => sum + g.available, 0) < quote.maxCredits) throw new HttpError(402, 'INSUFFICIENT_CREDITS', '可用算力不足，请先购买用量包');
  const reservation = (await client.query<{ id: string }>(`INSERT INTO billing_reservations(organization_id,workspace_id,user_id,task_id,quote_id,max_credits)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, [account.organizationId, user.workspaceId, user.id, taskId, quoteId, quote.maxCredits])).rows[0];
  let remaining = quote.maxCredits;
  for (const grant of grants.rows) {
    const credits = Math.min(remaining, grant.available);
    if (!credits) break;
    await client.query('UPDATE billing_grants SET available=available-$2,reserved=reserved+$2 WHERE id=$1', [grant.id, credits]);
    await client.query('INSERT INTO billing_allocations(reservation_id,grant_id,credits) VALUES($1,$2,$3)', [reservation.id, grant.id, credits]);
    remaining -= credits;
  }
  await client.query(`INSERT INTO billing_ledger(organization_id,workspace_id,actor_id,task_id,entry_type,available_delta,reserved_delta,reference_key,note)
    VALUES($1,$2,$3,$4,'reserve',$5,$6,$7,'客户确认报价，预占最大消耗')`,
  [account.organizationId, user.workspaceId, user.id, taskId, -quote.maxCredits, quote.maxCredits, `reserve:${reservation.id}`]);
  return true;
}

export async function freeGenerationAccess(client: PoolClient, user: BillingUser, account: BillingAccount | null) {
  const membership = (await client.query('SELECT role FROM memberships WHERE user_id=$1 AND workspace_id=$2', [user.id, user.workspaceId])).rows[0];
  if (account && account.status !== 'active') return false;
  if (!membership) return false;
  if (!account) return membership.role === 'platform_admin';
  if (account?.planCode !== 'trial') return false;
  // Paid or gifted trial accounts retain their existing credit accounting.
  return !(await client.query('SELECT 1 FROM billing_grants WHERE organization_id=$1 AND total>0 LIMIT 1', [account.organizationId])).rowCount;
}

export async function grantCredits(client: PoolClient, input: { organizationId: string; workspaceId: string; actorId: string;
  credits: number; kind: 'paid' | 'gift'; key: string; note: string }) {
  await client.query('SELECT 1 FROM billing_accounts WHERE organization_id=$1 FOR UPDATE', [input.organizationId]);
  const inserted = await client.query(`INSERT INTO billing_grants(organization_id,kind,available,total,source_key)
    VALUES($1,$2,$3,$3,$4) ON CONFLICT(organization_id,source_key) DO NOTHING RETURNING id`, [input.organizationId, input.kind, input.credits, input.key]);
  if (!inserted.rowCount) return false;
  await client.query(`INSERT INTO billing_ledger(organization_id,workspace_id,actor_id,entry_type,available_delta,reference_key,note)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [input.organizationId, input.workspaceId, input.actorId, input.kind, input.credits, input.key, input.note]);
  return true;
}
