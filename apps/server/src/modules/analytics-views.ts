import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { buildAnalyticsCsv } from './analytics-export.js';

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

export async function registerAnalyticsViewRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/api/v1/analytics/views/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${fields} FROM chart_views WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'CHART_VIEW_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  app.put<{ Params: { id: string }; Body: UpdateBody }>('/api/v1/analytics/views/:id', { schema: { params: idParams, body: updateSchema } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const updated = await client.query(
        `UPDATE chart_views
            SET name=COALESCE($3,name), view_type=COALESCE($4,view_type), config=COALESCE($5::jsonb,config), updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${fields}`,
        [request.params.id, user.workspaceId, body.name?.trim() ?? null, body.viewType ?? null, body.config ? JSON.stringify(body.config) : null],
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
    const outcome = await withTransaction(async (client) => {
      const result = await client.query(
        `INSERT INTO chart_views(workspace_id,name,view_type,config,created_by)
         VALUES($1,$2,$3,$4::jsonb,$5)
         ON CONFLICT (workspace_id, name)
         DO UPDATE SET view_type=EXCLUDED.view_type, config=EXCLUDED.config, updated_at=now()
         RETURNING ${fields}`,
        [user.workspaceId, body.name.trim(), body.viewType, JSON.stringify(body.config), user.id],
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

  app.get<{ Querystring: { period?: '7d' | '30d' } }>('/api/v1/analytics/export', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { period: { type: 'string', enum: ['7d', '30d'] } },
      },
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request);
    const days = request.query?.period === '30d' ? 30 : 7;

    const result = await query<{ id: string; name: string; budget: string; spend: string; gmv: string; status: string; createdAt: string }>(
      `SELECT id, name, budget::text AS budget, spend::text AS spend, gmv::text AS gmv, status, created_at::text AS "createdAt"
         FROM campaigns
        WHERE workspace_id=$1 AND created_at >= now() - ($2::int || ' days')::interval
        ORDER BY created_at DESC`,
      [user.workspaceId, days],
    );

    const rows = result?.rows ?? [];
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

        const csv = buildAnalyticsCsv(items, summary);
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="analytics-${days}d.csv"`)
      .send(csv);
    return reply;
  });
}
