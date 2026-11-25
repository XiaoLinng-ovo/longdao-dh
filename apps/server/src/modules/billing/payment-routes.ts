import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { audit, HttpError, idParams, pageProperties, pageResult, platformUser, workspaceUser } from '../../infrastructure/http.js';
import { ok } from '../../types.js';
import { accountForWorkspace, requirePlatformBillingOperator } from './service.js';
import { alipayAvailability, alipayVersions } from './alipay.js';
import { authorizeOrder, PaymentService, paymentFailure } from './payments.js';
import { reconcileAlipay } from './reconciliation.js';

const orderSelect = `SELECT o.id,o.snapshot,o.status,o.payment_channel AS "paymentChannel",o.created_at AS "createdAt",
  o.review_note AS "reviewNote",o.organization_id AS "organizationId",p.id AS "paymentId",p.merchant_order_no AS "merchantOrderNo",
  p.trade_no AS "tradeNo",p.status AS "paymentStatus",p.fulfillment,p.environment,p.expires_at AS "expiresAt",
  p.paid_at AS "paidAt",p.last_error AS "paymentError",r.id AS "refundId",r.status AS "refundStatus",r.last_error AS "refundError",
  r.reason AS "refundReason",r.amount_fen AS "refundAmountFen"
  FROM billing_orders o LEFT JOIN billing_payments p ON p.order_id=o.id LEFT JOIN billing_refunds r ON r.payment_id=p.id`;

export async function registerPaymentRoutes(app: FastifyInstance, service = new PaymentService()) {
  // Scope form parsing to the signed server callback, not the authenticated JSON API.
  void app.register(async callback => {
    callback.setErrorHandler(async (error, _request, reply) => {
      await paymentFailure('notify-parse', error);
      return reply.code(400).type('text/plain; charset=utf-8').send('failure');
    });
    callback.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 65536 }, (_request, body, done) => {
      const parameters: Record<string, string> = Object.create(null);
      for (const [key, value] of new URLSearchParams(String(body))) {
        if (Object.hasOwn(parameters, key) || ['__proto__', 'constructor', 'prototype'].includes(key)) {
          done(new HttpError(400, 'PAYMENT_NOTIFY_INVALID')); return;
        }
        parameters[key] = value;
      }
      done(null, parameters);
    });
    callback.post('/api/payments/alipay/notify', { bodyLimit: 65536 }, async (request, reply) => {
      try {
        if (!request.headers['content-type']?.split(';')[0].trim().toLowerCase().includes('application/x-www-form-urlencoded')) throw new HttpError(400, 'PAYMENT_NOTIFY_INVALID');
        await service.notify(request.body as Record<string, string>);
        return reply.type('text/plain; charset=utf-8').send('success');
      } catch (error) {
        await paymentFailure('notify', error);
        return reply.code(error instanceof HttpError && error.statusCode < 500 ? 400 : 503).type('text/plain; charset=utf-8').send('failure');
      }
    });
  });

  app.get('/api/v1/billing/payment-options', async request => ok(request, await alipayAvailability()));
  app.get<{ Querystring: { page: number; pageSize: number } }>('/api/v1/billing/orders', { schema: { querystring: {
    type: 'object', additionalProperties: false, properties: pageProperties,
  } } }, async request => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20 } = request.query;
    return ok(request, await withTransaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const account = await accountForWorkspace(client, user.workspaceId);
      if (!account||!['tenant_admin','platform_admin'].includes(user.role)) return pageResult([], 0, page, pageSize);
      const total = (await client.query('SELECT count(*)::int AS total FROM billing_orders WHERE organization_id=$1', [account.organizationId])).rows[0].total;
      const items = (await client.query(`${orderSelect} WHERE o.organization_id=$1 ORDER BY o.created_at DESC,o.id DESC LIMIT $2 OFFSET $3`,
        [account.organizationId, pageSize, (page - 1) * pageSize])).rows;
      return pageResult(items, total, page, pageSize);
    }));
  });
  app.get<{ Params: { id: string } }>('/api/v1/billing/orders/:id', { schema: { params: idParams } }, async request => {
    const user = await workspaceUser(request); await authorizeOrder(user, request.params.id);
    return ok(request, (await query(`${orderSelect} WHERE o.id=$1`, [request.params.id]))!.rows[0]);
  });
  app.post<{ Params: { id: string } }>('/api/v1/billing/orders/:id/pay', { schema: { params: idParams } }, async request => {
    const user = await workspaceUser(request);
    try { return ok(request, await service.begin(user, request.params.id)); }
    catch (error) { if (!(error instanceof HttpError) || error.statusCode >= 500) await paymentFailure('checkout', error); throw error; }
  });
  app.post<{ Params: { id: string } }>('/api/v1/billing/orders/:id/refresh-payment', { schema: { params: idParams } }, async request => {
    const user = await workspaceUser(request); await authorizeOrder(user, request.params.id);
    const payment = (await query('SELECT id FROM billing_payments WHERE order_id=$1', [request.params.id]))?.rows[0];
    if (payment) await service.sync(payment.id);
    return ok(request, (await query(`${orderSelect} WHERE o.id=$1`, [request.params.id]))!.rows[0]);
  });

  app.get<{ Querystring: { page: number; pageSize: number } }>('/api/v1/platform-billing/payments', { schema: { querystring: {
    type: 'object', additionalProperties: false, properties: pageProperties,
  } } }, async request => {
    const user = await platformUser(request); await requirePlatformBillingOperator(user.id);
    const { page = 1, pageSize = 20 } = request.query;
    const total = (await query("SELECT count(*)::int AS total FROM billing_orders WHERE payment_channel='alipay'"))!.rows[0].total;
    const items = (await query(`${orderSelect} WHERE o.payment_channel='alipay' ORDER BY o.created_at DESC,o.id DESC LIMIT $1 OFFSET $2`, [pageSize, (page - 1) * pageSize]))!.rows;
    const versions = await alipayVersions();
    return ok(request, { ...pageResult(items, total, page, pageSize), options: await alipayAvailability(), versions,
      errors: (await query('SELECT id,payment_id AS "paymentId",stage,error_code AS "errorCode",created_at AS "createdAt" FROM billing_payment_errors ORDER BY created_at DESC LIMIT 30'))!.rows,
      reconciliations: (await query('SELECT id,config_version AS "configVersion",bill_date::text AS "billDate",status,summary,differences,last_error AS "lastError",updated_at AS "updatedAt" FROM billing_reconciliations ORDER BY bill_date DESC,updated_at DESC LIMIT 30'))!.rows });
  });
  app.post<{ Params: { id: string } }>('/api/v1/platform-billing/payments/:id/refresh', { schema: { params: idParams } }, async request => {
    const user = await platformUser(request); await requirePlatformBillingOperator(user.id);
    const payment = (await query('SELECT order_id FROM billing_payments WHERE id=$1', [request.params.id]))?.rows[0];
    if (!payment) throw new HttpError(404, 'PAYMENT_NOT_FOUND');
    await service.sync(request.params.id);
    const refund = (await query('SELECT id FROM billing_refunds WHERE payment_id=$1', [request.params.id]))?.rows[0];
    if (refund) await service.syncRefund(refund.id);
    await withTransaction(client => audit(client, user.workspaceId, user.id, 'billing.payment.query', 'billing_order', payment.order_id, request.requestId));
    return ok(request, { refreshed: true });
  });
  app.post<{ Params: { id: string }; Body: { reason: string } }>('/api/v1/platform-billing/payments/:id/refund', { schema: {
    params: idParams, body: { type: 'object', additionalProperties: false, required: ['reason'], properties: {
      reason: { type: 'string', minLength: 1, maxLength: 200, pattern: '.*\\S.*' },
    } },
  } }, async request => {
    const user = await platformUser(request); await requirePlatformBillingOperator(user.id);
    return ok(request, await service.requestRefund(request.params.id, user, request.body.reason.trim(), request.requestId));
  });
  app.post<{ Body: { configVersion: string; billDate: string } }>('/api/v1/platform-billing/reconciliations', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['configVersion', 'billDate'], properties: {
      configVersion: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[\\w.-]+$' }, billDate: { type: 'string', format: 'date' },
    },
  } } }, async request => {
    const user = await platformUser(request); await requirePlatformBillingOperator(user.id);
    const result = await reconcileAlipay(request.body.configVersion, request.body.billDate, service.gateway);
    await withTransaction(client => audit(client, user.workspaceId, user.id, 'billing.reconciliation.run', 'billing_reconciliation', result.id, request.requestId));
    return ok(request, result);
  });
}
