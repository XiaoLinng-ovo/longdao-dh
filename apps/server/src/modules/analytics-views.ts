import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { buildAnalyticsCsv, type AnalyticsExportMeta } from './analytics-export.js';
import { executeSavedMetricView, validateSavedMetricViewConfig } from './metric-query.js';
import { loadSelectionVideoContext } from './video-selection-context.js';
import { VIDEO_MATERIAL_AVAILABLE_SQL } from './material-availability.js';

const fields = `id, workspace_id AS "workspaceId", name, view_type AS "viewType", config,
  created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"`;

const viewTypes = ['line', 'bar', 'funnel', 'table', 'metric'] as const;

const createSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'viewType', 'config'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    viewType: { type: 'string', enum: [...viewTypes] },
    config: { type: 'object' },
  },
};

const metricResultParams = {
  type: 'object',
  required: ['id'],
  properties: { id: uuidSchema },
  additionalProperties: false,
};

const updateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    viewType: { type: 'string', enum: [...viewTypes] },
    config: { type: 'object' },
  },
};

type ListQuery = { page: number; pageSize: number; viewType?: string };
type CreateBody = { name: string; viewType: string; config: Record<string, unknown> };
type UpdateBody = { name?: string; viewType?: string; config?: Record<string, unknown> };

function asNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function escapeCsv(value: string | number): string {
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

async function resolveViewConfig(workspaceId: string, config: Record<string, unknown>) {
  const sourceId = config.productId ?? config.product;
  if (typeof sourceId !== 'string' || !sourceId.trim()) return config;
  const [context] = await loadSelectionVideoContext(workspaceId, [sourceId.trim()]);
  return { ...config, productId: context.productId, ...(config.product !== undefined ? { product: context.productId } : {}) };
}

export async function registerAnalyticsViewRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/api/v1/analytics/views/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${fields} FROM chart_views WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'CHART_VIEW_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  app.get<{ Params: { id: string } }>('/api/v1/analytics/views/:id/result', { schema: { params: metricResultParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query<{ id: string; viewType: string; config: Record<string, unknown> }>(
      `SELECT id, view_type AS "viewType", config FROM chart_views WHERE id=$1 AND workspace_id=$2`,
      [request.params.id, user.workspaceId],
    );
    const view = result?.rows[0];
    if (!view) throw new HttpError(404, 'CHART_VIEW_NOT_FOUND');
    return ok(request, await executeSavedMetricView({ workspaceId: user.workspaceId, config: view.config, chartViewType: view.viewType }));
  });

  app.put<{ Params: { id: string }; Body: UpdateBody }>('/api/v1/analytics/views/:id', { schema: { params: idParams, body: updateSchema } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const config = body.config ? await resolveViewConfig(user.workspaceId, body.config) : undefined;
    if (config) validateSavedMetricViewConfig(config, body.viewType);
    const outcome = await withTransaction(async (client) => {
      const updated = await client.query(
        `UPDATE chart_views
            SET name=COALESCE($3,name), view_type=COALESCE($4,view_type), config=COALESCE($5::jsonb,config), updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${fields}`,
        [request.params.id, user.workspaceId, body.name?.trim() ?? null, body.viewType ?? null, config ? JSON.stringify(config) : null],
      );
      if (!updated.rowCount) throw new HttpError(404, 'CHART_VIEW_NOT_FOUND');
      await audit(client, user.workspaceId, user.id, 'analytics_view.update', 'chart_view', request.params.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, outcome);
  });

  app.get<{ Querystring: ListQuery }>('/api/v1/analytics/views', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...pageProperties,
          viewType: { type: 'string', enum: [...viewTypes] },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, viewType } = request.query;
    const values = [user.workspaceId, viewType ?? null];
    const base = `FROM chart_views WHERE workspace_id=$1 AND ($2::text IS NULL OR view_type=$2)`;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${fields} ${base} ORDER BY updated_at DESC, id DESC LIMIT $3 OFFSET $4`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: CreateBody }>('/api/v1/analytics/views', { schema: { body: createSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const config = await resolveViewConfig(user.workspaceId, body.config);
    validateSavedMetricViewConfig(config, body.viewType);
    const outcome = await withTransaction(async (client) => {
      const result = await client.query(
        `INSERT INTO chart_views(workspace_id,name,view_type,config,created_by)
         VALUES($1,$2,$3,$4::jsonb,$5)
         ON CONFLICT (workspace_id, name)
         DO UPDATE SET view_type=EXCLUDED.view_type, config=EXCLUDED.config, updated_at=now()
         RETURNING ${fields}`,
        [user.workspaceId, body.name.trim(), body.viewType, JSON.stringify(config), user.id],
      );
      const row = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'analytics_view.upsert', 'chart_view', row.id, request.requestId);
      return row;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.delete<{ Params: { id: string } }>('/api/v1/analytics/views/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const result = await withTransaction(async (client) => {
      const deleted = await client.query(`DELETE FROM chart_views WHERE id=$1 AND workspace_id=$2 RETURNING id`, [request.params.id, user.workspaceId]);
      if (!deleted.rowCount) throw new HttpError(404, 'CHART_VIEW_NOT_FOUND');
      await audit(client, user.workspaceId, user.id, 'analytics_view.delete', 'chart_view', request.params.id, request.requestId);
      return { deleted: true, id: request.params.id };
    });
    return ok(request, result);
  });

  app.get<{ Querystring: { period?: '7d' | '30d'; productId?: string } }>('/api/v1/analytics/export', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { period: { type: 'string', enum: ['7d', '30d'] }, productId: { type: 'string', minLength: 1, maxLength: 256 } },
      },
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request);
    const days = request.query?.period === '30d' ? 30 : 7;
    const pid = request.query.productId ? (await loadSelectionVideoContext(user.workspaceId, [request.query.productId]))[0].productId : null;

    const result = await query<{ id: string; name: string; budget: string; spend: string; gmv: string; status: string; createdAt: string }>(
      `SELECT id, name, budget::text AS budget, spend::text AS spend, gmv::text AS gmv, status, created_at::text AS "createdAt"
         FROM campaigns
        WHERE workspace_id=$1 AND created_at >= now() - ($2::int || ' days')::interval AND ($3::uuid IS NULL OR product_id=$3)
        ORDER BY created_at DESC`,
      [user.workspaceId, days, pid],
    );

    const rows = result?.rows ?? [];
    const metaRow = await query<{ orders: string; clicks: string; budget: string; spend: string; approved: string; tasks: string }>(
      `SELECT
         (SELECT count(*) FROM orders o WHERE o.workspace_id=$1 AND ($3::uuid IS NULL OR o.product_id=$3) AND coalesce(o.ordered_at,o.created_at) >= now() - ($2::int || ' days')::interval)::text AS orders,
         (SELECT coalesce(sum(coalesce((cm.metrics->>'clicks')::numeric,0)),0) FROM campaign_metrics cm JOIN campaigns c ON c.id=cm.campaign_id AND c.workspace_id=cm.workspace_id WHERE cm.workspace_id=$1 AND ($3::uuid IS NULL OR c.product_id=$3) AND cm.period_end >= current_date - $2::int)::text AS clicks,
         (SELECT coalesce(sum(coalesce(nullif(c.total_budget,0),c.budget)),0) FROM campaigns c WHERE c.workspace_id=$1 AND ($3::uuid IS NULL OR c.product_id=$3) AND c.created_at >= now() - ($2::int || ' days')::interval)::text AS budget,
         (SELECT coalesce(sum(c.spend),0) FROM campaigns c WHERE c.workspace_id=$1 AND ($3::uuid IS NULL OR c.product_id=$3) AND c.created_at >= now() - ($2::int || ' days')::interval)::text AS spend,
         (SELECT count(*) FROM video_materials vm JOIN assets a ON a.id=vm.asset_id AND a.workspace_id=vm.workspace_id WHERE vm.workspace_id=$1 AND ($3::uuid IS NULL OR vm.product_id=$3) AND ${VIDEO_MATERIAL_AVAILABLE_SQL} AND vm.created_at >= now() - ($2::int || ' days')::interval)::text AS approved,
         (SELECT count(*) FROM generation_tasks gt WHERE gt.workspace_id=$1 AND ($3::uuid IS NULL OR gt.product_id=$3) AND gt.status='succeeded' AND gt.created_at >= now() - ($2::int || ' days')::interval)::text AS tasks`,
      [user.workspaceId, days, pid],
    );
    const metrics = metaRow?.rows[0];
    const toNumber = (value: string | undefined) => Number(value ?? 0) || 0;
    const ordersCount = toNumber(metrics?.orders);
    const clicks = toNumber(metrics?.clicks);
    const budgetTotal = toNumber(metrics?.budget);
    const spendTotal = toNumber(metrics?.spend);
    const approvedCount = toNumber(metrics?.approved);
    const taskCount = toNumber(metrics?.tasks);
    const viewsFallback = await query<{ views: string }>(
      `SELECT coalesce(sum(vm.views),0)::text AS views FROM video_materials vm JOIN assets a ON a.id=vm.asset_id AND a.workspace_id=vm.workspace_id WHERE vm.workspace_id=$1 AND ($3::uuid IS NULL OR vm.product_id=$3) AND ${VIDEO_MATERIAL_AVAILABLE_SQL} AND vm.created_at >= now() - ($2::int || ' days')::interval`,
      [user.workspaceId, days, pid],
    );
    const views = toNumber(viewsFallback?.rows[0]?.views);
    const conversionBase = clicks > 0 ? clicks : views;
    const exportMeta: AnalyticsExportMeta = {
      period: days === 30 ? '近30天' : '近7天',
      periodStart: `now() - ${days} days`,
      periodEnd: 'now()',
      timezone: 'Asia/Shanghai',
      currency: 'CNY',
      generatedAt: new Date().toISOString(),
      contentConversionRate: conversionBase > 0 ? Number(((ordersCount / conversionBase) * 100).toFixed(2)) : 0,
      budgetUsageRate: budgetTotal > 0 ? Number(((spendTotal / budgetTotal) * 100).toFixed(2)) : 0,
      materialOutputEfficiency: taskCount > 0 ? Number((approvedCount / taskCount).toFixed(3)) : 0,
    };
    const items = rows.map((row) => ({
      name: row.name,
      status: row.status,
      budget: asNumber(row.budget),
      spend: asNumber(row.spend),
      gmv: asNumber(row.gmv),
      roi: asNumber(row.spend) > 0 ? Number((asNumber(row.gmv) / asNumber(row.spend)).toFixed(3)) : 0,
      createdAt: row.createdAt.slice(0, 10),
    }));
    const summary = {
      budget: items.reduce((sum, item) => sum + item.budget, 0),
      spend: items.reduce((sum, item) => sum + item.spend, 0),
      gmv: items.reduce((sum, item) => sum + item.gmv, 0),
      roi: (() => {
        const s = items.reduce((sum, item) => sum + item.spend, 0);
        const g = items.reduce((sum, item) => sum + item.gmv, 0);
        return s > 0 ? Number((g / s).toFixed(3)) : 0;
      })(),
    };

        const csv = buildAnalyticsCsv(items, summary, exportMeta);
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="analytics-${days}d.csv"`)
      .send(csv);
    return reply;
  });
}
