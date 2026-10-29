import type { FastifyInstance } from 'fastify';
import { randomBytes, createHash } from 'node:crypto';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { workspaceUser, writerRoles, HttpError, uuidSchema, idParams, audit } from '../../infrastructure/http.js';
import { ok } from '../../types.js';
import { videoSettings } from '../fission-original.js';
import { accountForWorkspace, createQuote, freeGenerationAccess, grantCredits, isPlatformBillingOperator, requireOwner,
  requirePlatformBillingOperator, type TaskSpecification } from './service.js';
import { ordinaryVideoDuration, videoTrialUsage } from '../video-trial.js';

const text = { type: 'string', minLength: 1, maxLength: 500, pattern: '.*\\S.*' };
const key = { type: 'string', minLength: 1, maxLength: 128, pattern: '.*\\S.*' };
const positive = { type: 'integer', minimum: 1, maximum: 100000000 };
const productFields = { name: { ...text, maxLength: 120 }, priceFen: positive, credits: positive,
  planCode: { anyOf: [{ type: 'string', enum: ['trial', 'standard', 'team'] }, { type: 'null' }] },
  durationDays: { type: 'integer', minimum: 0, maximum: 366 }, enabled: { type: 'boolean' } };

export async function registerBillingRoutes(app: FastifyInstance) {
  app.post<{ Body: { email: string } }>('/api/v1/platform-billing/invitations', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['email'], properties: { email: { type: 'string', format: 'email', maxLength: 254 } },
  } } }, async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    const code = randomBytes(24).toString('base64url');
    const invitation = await withTransaction(async client => {
      const row = (await client.query(`INSERT INTO billing_invitations(email,token_hash,created_by) VALUES($1,$2,$3)
        RETURNING id,expires_at AS "expiresAt"`, [request.body.email.trim().toLowerCase(), createHash('sha256').update(code).digest('hex'), user.id])).rows[0];
      await audit(client, user.workspaceId, user.id, 'billing.invitation.create', 'billing_invitation', row.id, request.requestId);
      return row;
    });
    return ok(request, { ...invitation, code });
  });
  app.get('/api/v1/billing', async request => {
    const user = await workspaceUser(request);
    const operator = await isPlatformBillingOperator(user.id);
    return ok(request, await withTransaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const account = await accountForWorkspace(client, user.workspaceId);
      const videoAllowance = await videoTrialUsage(client, user.id, user.workspaceId);
      const freeGeneration = await freeGenerationAccess(client, user, account);
      const products = (await client.query(`SELECT id,name,price_fen AS "priceFen",credits,plan_code AS "planCode",duration_days AS "durationDays"
        FROM billing_products WHERE enabled=true ORDER BY price_fen,id`)).rows;
      const rates = (await client.query('SELECT service,name,credits,version FROM billing_rates ORDER BY service')).rows;
      if (!account) return { account: null, freeGeneration, videoAllowance, isPlatformOperator: operator, canPurchase: false, products, rates, balances: [], ledger: [], orders: [], reservations: [] };
      const balances = (await client.query(`SELECT kind,sum(available)::int AS available,sum(reserved)::int AS reserved,sum(consumed)::int AS consumed
        FROM billing_grants WHERE organization_id=$1 GROUP BY kind`, [account.organizationId])).rows;
      const ledger = (await client.query(`SELECT id,entry_type AS type,available_delta AS "availableDelta",reserved_delta AS "reservedDelta",
        consumed_delta AS "consumedDelta",task_id AS "taskId",note,created_at AS "createdAt"
        FROM billing_ledger WHERE organization_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, [account.organizationId])).rows;
      const orders = (await client.query(`SELECT id,snapshot,status,review_note AS "reviewNote",created_at AS "createdAt"
        FROM billing_orders WHERE organization_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, [account.organizationId])).rows;
      const reservations = (await client.query(`SELECT r.id,r.task_id AS "taskId",t.task_type AS "taskType",r.status,
        r.max_credits AS "maxCredits",r.settled_credits AS "settledCredits",r.created_at AS "createdAt"
        FROM billing_reservations r JOIN generation_tasks t ON t.id=r.task_id
        WHERE r.organization_id=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 100`, [account.organizationId])).rows;
      return { account, freeGeneration, videoAllowance, isPlatformOperator: operator, canPurchase: account.ownerUserId === user.id, products, rates, balances, ledger, orders, reservations };
    }));
  });

  app.post<{ Body: TaskSpecification }>('/api/v1/billing/quotes', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['type'], properties: {
      type: { enum: ['frame-analysis', 'storyboard', 'product-video', 'batch-fission'] }, parameters: { type: 'object' },
      inputAssetId: uuidSchema, productId: uuidSchema, videoId: uuidSchema,
      provider: { type: 'string', maxLength: 120 }, model: { type: 'string', maxLength: 120 }, promptVersion: { type: 'string', maxLength: 120 },
    },
  } } }, async request => {
    const user = await workspaceUser(request, writerRoles);
    const input = { ...request.body, parameters: { ...request.body.parameters } };
    if (input.parameters.renderMode === 'ai-original' && input.type !== 'frame-analysis') {
      input.parameters.durationSeconds = (await videoSettings(user.workspaceId)).durationSeconds;
    }
    if (user.role !== 'platform_admin' && input.type !== 'frame-analysis') input.parameters.durationSeconds = ordinaryVideoDuration;
    return ok(request, await withTransaction(client => createQuote(client, user, input)));
  });

  app.post<{ Body: { productId: string; idempotencyKey: string } }>('/api/v1/billing/orders', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['productId', 'idempotencyKey'], properties: { productId: uuidSchema, idempotencyKey: key },
  } } }, async request => {
    const user = await workspaceUser(request);
    return ok(request, await withTransaction(async client => {
      const account = await accountForWorkspace(client, user.workspaceId, true);
      if (!account) throw new HttpError(403, 'BILLING_ACCOUNT_REQUIRED', '请先联系平台开通客户账户');
      requireOwner(account, user.id);
      const existing = (await client.query('SELECT id,status,product_id FROM billing_orders WHERE organization_id=$1 AND idempotency_key=$2', [account.organizationId, request.body.idempotencyKey])).rows[0];
      if (existing) {
        if (existing.product_id !== request.body.productId) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
        return { id: existing.id, status: existing.status };
      }
      const product = (await client.query(`SELECT id,name,price_fen AS "priceFen",credits,plan_code AS "planCode",duration_days AS "durationDays"
        FROM billing_products WHERE id=$1 AND enabled=true FOR SHARE`, [request.body.productId])).rows[0];
      if (!product) throw new HttpError(404, 'BILLING_PRODUCT_UNAVAILABLE', '商品已下架，请刷新后重试');
      const order = (await client.query(`INSERT INTO billing_orders(organization_id,workspace_id,created_by,product_id,snapshot,idempotency_key)
        VALUES($1,$2,$3,$4,$5::jsonb,$6) RETURNING id,status`, [account.organizationId, user.workspaceId, user.id, product.id, JSON.stringify(product), request.body.idempotencyKey])).rows[0];
      await audit(client, user.workspaceId, user.id, 'billing.order.create', 'billing_order', order.id, request.requestId);
      return order;
    }));
  });

  app.get('/api/v1/platform-billing', async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    const [customers, orders, products, rates, plans, pending] = await Promise.all([
      query(`SELECT w.id AS "workspaceId",w.name,o.id AS "organizationId",o.name AS "organizationName",u.email AS "ownerEmail",
        a.plan_code AS "planCode",a.status,a.subscription_until AS "subscriptionUntil",
        COALESCE((SELECT sum(available) FROM billing_grants g WHERE g.organization_id=o.id),0)::int AS available
        FROM workspaces w JOIN organizations o ON o.id=w.organization_id LEFT JOIN billing_accounts a ON a.organization_id=o.id
        LEFT JOIN users u ON u.id=a.owner_user_id ORDER BY w.created_at DESC LIMIT 200`),
      query(`SELECT b.id,b.workspace_id AS "workspaceId",w.name AS "customerName",b.snapshot,b.status,b.created_at AS "createdAt",b.review_note AS "reviewNote"
        FROM billing_orders b JOIN workspaces w ON w.id=b.workspace_id ORDER BY (b.status='pending') DESC,b.created_at DESC LIMIT 200`),
      query(`SELECT id,name,price_fen AS "priceFen",credits,plan_code AS "planCode",duration_days AS "durationDays",enabled FROM billing_products ORDER BY updated_at DESC`),
      query('SELECT service,name,credits,version FROM billing_rates ORDER BY service'),
      query('SELECT code,name,concurrency_limit AS "concurrencyLimit" FROM billing_plans ORDER BY concurrency_limit'),
      query(`SELECT r.id,r.task_id AS "taskId",w.name AS "customerName",r.max_credits AS "maxCredits",t.status AS "taskStatus",t.error_code AS "errorCode"
        FROM billing_reservations r JOIN workspaces w ON w.id=r.workspace_id JOIN generation_tasks t ON t.id=r.task_id WHERE r.status='pending' ORDER BY r.created_at LIMIT 200`),
    ]);
    return ok(request, { customers: customers?.rows ?? [], orders: orders?.rows ?? [], products: products?.rows ?? [], rates: rates?.rows ?? [], plans: plans?.rows ?? [], pending: pending?.rows ?? [] });
  });

  app.post<{ Body: { workspaceId: string; ownerEmail: string; planCode: string; subscriptionUntil: string; status: string } }>('/api/v1/platform-billing/customers', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['workspaceId', 'ownerEmail', 'planCode', 'subscriptionUntil', 'status'], properties: {
      workspaceId: uuidSchema, ownerEmail: { type: 'string', maxLength: 254 }, planCode: { enum: ['trial', 'standard', 'team'] },
      subscriptionUntil: { type: 'string', format: 'date-time' }, status: { enum: ['active', 'suspended'] },
    },
  } } }, async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    const body = request.body;
    return ok(request, await withTransaction(async client => {
      const owner = (await client.query(`SELECT w.organization_id,u.id AS user_id FROM workspaces w
        JOIN memberships m ON m.workspace_id=w.id JOIN users u ON u.id=m.user_id
        WHERE w.id=$1 AND lower(u.email)=lower($2)`, [body.workspaceId, body.ownerEmail.trim()])).rows[0];
      if (!owner) throw new HttpError(400, 'BILLING_OWNER_NOT_MEMBER', '所有者必须是该工作区已有成员');
      await client.query(`INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until,status)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(organization_id) DO UPDATE SET owner_user_id=$2,plan_code=$3,subscription_until=$4,status=$5`,
      [owner.organization_id, owner.user_id, body.planCode, body.subscriptionUntil, body.status]);
      await audit(client, body.workspaceId, user.id, 'billing.customer.configure', 'organization', owner.organization_id, request.requestId);
      return { configured: true };
    }));
  });

  app.post<{ Body: { workspaceId: string; credits: number; reason: string; idempotencyKey: string } }>('/api/v1/platform-billing/grants', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['workspaceId', 'credits', 'reason', 'idempotencyKey'],
    properties: { workspaceId: uuidSchema, credits: positive, reason: text, idempotencyKey: key },
  } } }, async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    return ok(request, await withTransaction(async client => {
      const body = request.body;
      const account = await accountForWorkspace(client, body.workspaceId, true);
      if (!account) throw new HttpError(404, 'BILLING_ACCOUNT_REQUIRED');
      const source = `gift:${body.idempotencyKey}`;
      const existing = (await client.query('SELECT total FROM billing_grants WHERE organization_id=$1 AND source_key=$2', [account.organizationId, source])).rows[0];
      if (existing && existing.total !== body.credits) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
      const created = await grantCredits(client, { organizationId: account.organizationId, workspaceId: body.workspaceId,
        actorId: user.id, credits: body.credits, kind: 'gift', key: source, note: body.reason });
      if (created) await audit(client, body.workspaceId, user.id, 'billing.gift.issue', 'organization', account.organizationId, request.requestId);
      return { created };
    }));
  });

  app.post<{ Params: { id: string }; Body: { decision: 'approved' | 'rejected'; reference?: string; note: string; amountFen?: number } }>('/api/v1/platform-billing/orders/:id/review', { schema: { params: idParams, body: {
    type: 'object', additionalProperties: false, required: ['decision', 'note'], properties: {
      decision: { enum: ['approved', 'rejected'] }, reference: { ...text, maxLength: 128 }, note: text, amountFen: positive,
    },
  } } }, async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    return ok(request, await withTransaction(async client => {
      const order = (await client.query(`SELECT * FROM billing_orders WHERE id=$1 FOR UPDATE`, [request.params.id])).rows[0];
      if (!order) throw new HttpError(404, 'BILLING_ORDER_NOT_FOUND');
      const body = request.body;
      if (order.status !== 'pending') {
        if (order.status !== body.decision || (order.status === 'approved' && (order.payment_reference !== body.reference || order.snapshot.priceFen !== body.amountFen))) throw new HttpError(409, 'BILLING_ORDER_ALREADY_REVIEWED');
        return { status: order.status };
      }
      if (order.created_by === user.id) throw new HttpError(403, 'BILLING_SELF_APPROVAL_DENIED', '订单创建者不可审核自己的订单');
      if (body.decision === 'approved') {
        if (!body.reference?.trim() || body.amountFen !== order.snapshot.priceFen) throw new HttpError(400, 'PAYMENT_VERIFICATION_REQUIRED', '请输入唯一收款流水号和与订单一致的实收金额');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`payment:${body.reference}`]);
        if ((await client.query('SELECT 1 FROM billing_orders WHERE payment_reference=$1', [body.reference])).rowCount) throw new HttpError(409, 'PAYMENT_REFERENCE_USED', '该收款流水号已用于其他订单');
        await grantCredits(client, { organizationId: order.organization_id, workspaceId: order.workspace_id, actorId: user.id,
          credits: order.snapshot.credits, kind: 'paid', key: `order:${order.id}`, note: `人工核验到账：${order.snapshot.name}` });
        if (order.snapshot.planCode) {
          const account = (await client.query('SELECT plan_code,subscription_until FROM billing_accounts WHERE organization_id=$1 FOR UPDATE', [order.organization_id])).rows[0];
          // Cross-plan changes start now; only renewal of the same plan extends remaining time.
          await client.query(`UPDATE billing_accounts SET plan_code=$2,subscription_until=
            CASE WHEN plan_code=$2 THEN GREATEST(subscription_until,now()) ELSE now() END+($3*interval '1 day') WHERE organization_id=$1`,
          [order.organization_id, order.snapshot.planCode, order.snapshot.durationDays]);
          if (!account) throw new HttpError(404, 'BILLING_ACCOUNT_REQUIRED');
        }
      }
      await client.query(`UPDATE billing_orders SET status=$2,payment_reference=$3,review_note=$4,reviewed_by=$5,reviewed_at=now() WHERE id=$1`,
      [order.id, body.decision, body.decision === 'approved' ? body.reference : null, body.note, user.id]);
      await audit(client, order.workspace_id, user.id, `billing.order.${body.decision}`, 'billing_order', order.id, request.requestId);
      return { status: body.decision };
    }));
  });

  app.post<{ Body: { name: string; priceFen: number; credits: number; planCode: string | null; durationDays: number; enabled: boolean } }>('/api/v1/platform-billing/products', { schema: { body: {
    type: 'object', additionalProperties: false, required: Object.keys(productFields), properties: productFields,
  } } }, async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    const b = request.body;
    if (Boolean(b.planCode) !== (b.durationDays > 0)) throw new HttpError(400, 'BILLING_PRODUCT_INVALID', '套餐须设置有效天数，用量包不设置套餐时长');
    return ok(request, await withTransaction(async client => {
      const result = (await client.query(`INSERT INTO billing_products(name,price_fen,credits,plan_code,duration_days,enabled) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [b.name, b.priceFen, b.credits, b.planCode, b.durationDays, b.enabled])).rows[0];
      await audit(client, user.workspaceId, user.id, 'billing.product.create', 'billing_product', result.id, request.requestId);
      return result;
    }));
  });
  app.patch<{ Params: { id: string }; Body: { enabled: boolean } }>('/api/v1/platform-billing/products/:id', { schema: { params: idParams, body: {
    type: 'object', additionalProperties: false, required: ['enabled'], properties: { enabled: { type: 'boolean' } },
  } } }, async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    return ok(request, await withTransaction(async client => {
      const r = await client.query('UPDATE billing_products SET enabled=$2,updated_at=now() WHERE id=$1 RETURNING id', [request.params.id, request.body.enabled]);
      if (!r.rowCount) throw new HttpError(404, 'BILLING_PRODUCT_NOT_FOUND');
      await audit(client, user.workspaceId, user.id, 'billing.product.publish', 'billing_product', request.params.id, request.requestId);
      return { updated: true };
    }));
  });
  app.put<{ Body: { service: string; credits: number } }>('/api/v1/platform-billing/rates', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['service', 'credits'], properties: {
      service: { enum: ['frame-analysis', 'storyboard', 'video-remix', 'video-original'] }, credits: { ...positive, maximum: 100000 },
    },
  } } }, async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    return ok(request, await withTransaction(async client => {
      await client.query('UPDATE billing_rates SET credits=$2,version=version+1,updated_at=now() WHERE service=$1', [request.body.service, request.body.credits]);
      await audit(client, user.workspaceId, user.id, 'billing.rate.change', 'workspace', user.workspaceId, request.requestId);
      return { updated: true };
    }));
  });
  app.post<{ Params: { id: string }; Body: { chargeCredits: number; note: string } }>('/api/v1/platform-billing/reservations/:id/reconcile', { schema: { params: idParams, body: {
    type: 'object', additionalProperties: false, required: ['chargeCredits', 'note'], properties: { chargeCredits: { type: 'integer', minimum: 0, maximum: 100000000 }, note: text },
  } } }, async request => {
    const user = await workspaceUser(request);
    await requirePlatformBillingOperator(user.id);
    return ok(request, await withTransaction(async client => {
      const row = (await client.query('SELECT task_id FROM billing_reservations WHERE id=$1', [request.params.id])).rows[0];
      if (!row) throw new HttpError(404, 'BILLING_RESERVATION_NOT_FOUND');
      const task = (await client.query('SELECT status FROM generation_tasks WHERE id=$1 FOR UPDATE', [row.task_id])).rows[0];
      const r = (await client.query('SELECT * FROM billing_reservations WHERE id=$1 FOR UPDATE', [request.params.id])).rows[0];
      if (['settled', 'released'].includes(r.status) && r.settled_credits === request.body.chargeCredits) return { reconciled: true };
      if (r.status !== 'pending' || !['failed', 'cancelled', 'succeeded'].includes(task.status)) throw new HttpError(409, 'BILLING_RECONCILIATION_STATE_INVALID');
      if (request.body.chargeCredits > r.max_credits) throw new HttpError(400, 'BILLING_SETTLEMENT_EXCEEDS_QUOTE');
      await client.query('SELECT billing_finish_reservation($1,$2,$3,$4)', [r.task_id, request.body.chargeCredits, request.body.note, user.id]);
      await audit(client, r.workspace_id, user.id, 'billing.reservation.reconcile', 'generation_task', r.task_id, request.requestId);
      return { reconciled: true };
    }));
  });
}
