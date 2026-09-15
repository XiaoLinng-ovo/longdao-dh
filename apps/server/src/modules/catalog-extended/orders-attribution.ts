import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../../infrastructure/http.js';
import { ok } from '../../types.js';
import { isObjectRecord } from './shared.js';
import { loadOrderForRefund, resolveRefundAmount, validateRefundAmount, toMinorUnits, netAmount } from '../../modules/commerce-metrics.js';

const orderFields = `id, workspace_id AS "workspaceId", platform, external_order_id AS "externalOrderId",
  product_id AS "productId", campaign_id AS "campaignId", amount::text AS amount, (amount * 100)::bigint AS "amountMinor",
  currency, status, refund_amount::text AS "refundAmount", (refund_amount * 100)::bigint AS "refundAmountMinor",
  ordered_at AS "orderedAt", created_at AS "createdAt", updated_at AS "updatedAt"`;
const attributionFields = `id, workspace_id AS "workspaceId", order_id AS "orderId", campaign_id AS "campaignId",
  video_material_id AS "videoMaterialId", click_window_days AS "clickWindowDays", view_window_days AS "viewWindowDays",
  attribution_type AS "attributionType", attributed_at AS "attributedAt", metadata, created_at AS "createdAt"`;

const orderCreateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['platform', 'externalOrderId'],
  properties: {
    platform: { type: 'string', minLength: 1, maxLength: 80 },
    externalOrderId: { type: 'string', minLength: 1, maxLength: 200 },
    productId: uuidSchema,
    campaignId: uuidSchema,
    amount: { type: 'number', minimum: 0 },
    currency: { type: 'string', minLength: 1, maxLength: 12 },
    status: { type: 'string', enum: ['pending', 'paid', 'refunded', 'partial_refund', 'cancelled'] },
    refundAmount: { type: 'number', minimum: 0 },
    orderedAt: { type: 'string', format: 'date-time' },
  },
};

const attributionCreateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    campaignId: uuidSchema,
    videoMaterialId: uuidSchema,
    clickWindowDays: { type: 'integer', minimum: 0 },
    viewWindowDays: { type: 'integer', minimum: 0 },
    attributionType: { type: 'string', enum: ['click', 'view', 'manual', 'unknown'] },
    metadata: { type: 'object' },
  },
};

const refundSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['status'],
  properties: {
    status: { type: 'string', enum: ['partial_refund', 'refunded'] },
    refundAmount: { type: 'number', minimum: 0 },
  },
};

type OrderBody = {
  platform: string;
  externalOrderId: string;
  productId?: string;
  campaignId?: string;
  amount?: number;
  currency?: string;
  status?: 'pending' | 'paid' | 'refunded' | 'partial_refund' | 'cancelled';
  refundAmount?: number;
  orderedAt?: string;
};
type OrdersQuery = { page: number; pageSize: number; status?: string; productId?: string; campaignId?: string };
type AttributionBody = { campaignId?: string; videoMaterialId?: string; clickWindowDays?: number; viewWindowDays?: number; attributionType?: 'click' | 'view' | 'manual' | 'unknown'; metadata?: Record<string, unknown> };
type AttributionsQuery = { page: number; pageSize: number; orderId?: string; campaignId?: string; videoMaterialId?: string; attributionType?: string };
type RefundBody = { status: 'partial_refund' | 'refunded'; refundAmount?: number };

export async function registerOrdersAttributionRoutes(app: FastifyInstance) {
  app.get<{ Querystring: OrdersQuery }>('/api/v1/orders', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { ...pageProperties, status: { type: 'string', enum: ['pending', 'paid', 'refunded', 'partial_refund', 'cancelled'] }, productId: uuidSchema, campaignId: uuidSchema },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, status, productId, campaignId } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, status ?? null, productId ?? null, campaignId ?? null];
      const base = `FROM orders WHERE workspace_id=$1 AND ($2::text IS NULL OR status=$2) AND ($3::uuid IS NULL OR product_id=$3) AND ($4::uuid IS NULL OR campaign_id=$4)`;
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${orderFields} ${base} ORDER BY COALESCE(ordered_at, created_at) DESC, id DESC LIMIT $5 OFFSET $6`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: OrderBody }>('/api/v1/orders', { schema: { body: orderCreateSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      if (body.productId) {
        const product = await client.query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.productId]);
        if (!product.rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      }
      if (body.campaignId) {
        const campaign = await client.query("SELECT 1 FROM campaigns WHERE workspace_id=$1 AND id=$2 FOR SHARE", [user.workspaceId, body.campaignId]);
        if (!campaign.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      }
      const result = await client.query(`INSERT INTO orders(workspace_id,platform,external_order_id,product_id,campaign_id,amount,currency,status,refund_amount,ordered_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${orderFields}`,
        [user.workspaceId, body.platform.trim(), body.externalOrderId.trim(), body.productId ?? null, body.campaignId ?? null, body.amount ?? 0, body.currency ?? 'CNY', body.status ?? 'pending', body.refundAmount ?? 0, body.orderedAt ?? null]);
      const order = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'order.create', 'order', order.id, request.requestId);
      return order;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Params: { id: string } }>('/api/v1/orders/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${orderFields} FROM orders WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'ORDER_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  app.post<{ Params: { id: string }; Body: RefundBody }>('/api/v1/orders/:id/refund', { schema: { params: idParams, body: refundSchema } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const current = await loadOrderForRefund(client, user.workspaceId, request.params.id);
      if (!current) throw new HttpError(404, 'ORDER_NOT_FOUND');
      const currentAmount = Number(current.amount);
      const refund = resolveRefundAmount(body.refundAmount, body.status, currentAmount);
      const validation = validateRefundAmount(refund, currentAmount);
      if (validation) throw new HttpError(400, validation);
      const refundResult = await client.query(
        `UPDATE orders SET status=$3, refund_amount=$4::numeric(18,2), updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING id, amount::text AS amount, refund_amount::text AS "refundAmount", currency, status, updated_at::text AS "updatedAt"`,
        [request.params.id, user.workspaceId, body.status, refund.toFixed(2)],
      );
      const order = refundResult.rows[0]!;
      await audit(client, user.workspaceId, user.id, 'order.refund', 'order', order.id, request.requestId);
      return {
        ...order,
        amountMinor: toMinorUnits(Number(order.amount)),
        refundAmountMinor: toMinorUnits(Number(order.refundAmount)),
        netAmount: netAmount(Number(order.amount), Number(order.refundAmount)),
      };
    });
    return ok(request, outcome);
  });

  app.get<{ Params: { id: string }; Querystring: OrdersQuery }>('/api/v1/campaigns/:id/orders', {
    schema: {
      params: idParams,
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { ...pageProperties, status: { type: 'string', enum: ['pending', 'paid', 'refunded', 'partial_refund', 'cancelled'] }, productId: uuidSchema },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const campaign = await query('SELECT 1 FROM campaigns WHERE workspace_id=$1 AND id=$2', [user.workspaceId, request.params.id]);
    if (!campaign?.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
    const { page = 1, pageSize = 20, status, productId } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, request.params.id, status ?? null, productId ?? null];
      const base = `FROM orders WHERE workspace_id=$1 AND campaign_id=$2 AND ($3::text IS NULL OR status=$3) AND ($4::uuid IS NULL OR product_id=$4)`;
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${orderFields} ${base} ORDER BY COALESCE(ordered_at, created_at) DESC, id DESC LIMIT $5 OFFSET $6`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string }; Querystring: AttributionsQuery }>('/api/v1/campaigns/:id/attributions', {
    schema: {
      params: idParams,
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...pageProperties,
          orderId: uuidSchema,
          videoMaterialId: uuidSchema,
          attributionType: { type: 'string', enum: ['click', 'view', 'manual', 'unknown'] },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const campaign = await query('SELECT 1 FROM campaigns WHERE workspace_id=$1 AND id=$2', [user.workspaceId, request.params.id]);
    if (!campaign?.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
    const { page = 1, pageSize = 20, orderId, videoMaterialId, attributionType } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, request.params.id, orderId ?? null, videoMaterialId ?? null, attributionType ?? null];
      const base = `FROM attribution_records WHERE workspace_id=$1 AND campaign_id=$2 AND ($3::uuid IS NULL OR order_id=$3) AND ($4::uuid IS NULL OR video_material_id=$4) AND ($5::text IS NULL OR attribution_type=$5)`;
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${attributionFields} ${base} ORDER BY attributed_at DESC, id DESC LIMIT $6 OFFSET $7`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Params: { id: string }; Body: AttributionBody }>('/api/v1/orders/:id/attribution', {
    schema: { params: idParams, body: attributionCreateSchema },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    if (!isObjectRecord(body.metadata ?? {})) throw new HttpError(400, 'INVALID_METADATA', 'metadata must be a JSON object');
    const outcome = await withTransaction(async (client) => {
      const order = await client.query('SELECT 1 FROM orders WHERE workspace_id=$1 AND id=$2 FOR SHARE', [user.workspaceId, request.params.id]);
      if (!order.rowCount) throw new HttpError(404, 'ORDER_NOT_FOUND');
      if (body.campaignId) {
        const campaign = await client.query('SELECT 1 FROM campaigns WHERE workspace_id=$1 AND id=$2 FOR SHARE', [user.workspaceId, body.campaignId]);
        if (!campaign.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      }
      if (body.videoMaterialId) {
        const video = await client.query('SELECT 1 FROM video_materials WHERE workspace_id=$1 AND id=$2 FOR SHARE', [user.workspaceId, body.videoMaterialId]);
        if (!video.rowCount) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
      }
      const result = await client.query(`INSERT INTO attribution_records(workspace_id,order_id,campaign_id,video_material_id,click_window_days,view_window_days,attribution_type,metadata)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING ${attributionFields}`,
        [user.workspaceId, request.params.id, body.campaignId ?? null, body.videoMaterialId ?? null, body.clickWindowDays ?? 7, body.viewWindowDays ?? 1, body.attributionType ?? 'click', JSON.stringify(body.metadata ?? {})]);
      const attribution = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'order_attribution.create', 'order', request.params.id, request.requestId);
      return attribution;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: AttributionsQuery }>('/api/v1/attributions', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...pageProperties,
          orderId: uuidSchema,
          campaignId: uuidSchema,
          videoMaterialId: uuidSchema,
          attributionType: { type: 'string', enum: ['click', 'view', 'manual', 'unknown'] },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, orderId, campaignId, videoMaterialId, attributionType } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, orderId ?? null, campaignId ?? null, videoMaterialId ?? null, attributionType ?? null];
      const base = `FROM attribution_records WHERE workspace_id=$1 AND ($2::uuid IS NULL OR order_id=$2) AND ($3::uuid IS NULL OR campaign_id=$3) AND ($4::uuid IS NULL OR video_material_id=$4) AND ($5::text IS NULL OR attribution_type=$5)`;
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${attributionFields} ${base} ORDER BY attributed_at DESC, id DESC LIMIT $6 OFFSET $7`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });
}
