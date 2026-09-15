import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../../infrastructure/http.js';
import { ok } from '../../types.js';
import { asDateString, requireDateRange, isObjectRecord } from './shared.js';

const fields = `id, workspace_id AS "workspaceId", video_material_id AS "videoMaterialId",
  period_start AS "periodStart", period_end AS "periodEnd", metrics, captured_at AS "capturedAt"`;

const createSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['periodStart', 'periodEnd', 'metrics'],
  properties: {
    periodStart: { type: 'string', format: 'date' },
    periodEnd: { type: 'string', format: 'date' },
    metrics: { type: 'object' },
  },
};

type MetricsQuery = { page: number; pageSize: number; periodStart?: string; periodEnd?: string };
type MetricsBody = { periodStart: string; periodEnd: string; metrics: Record<string, unknown> };

export async function registerMaterialMetricsRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string }; Querystring: MetricsQuery }>('/api/v1/video-materials/:id/metrics', {
    schema: {
      params: idParams,
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...pageProperties,
          periodStart: { type: 'string', format: 'date' },
          periodEnd: { type: 'string', format: 'date' },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const video = await query("SELECT 1 FROM video_materials WHERE workspace_id=$1 AND id=$2", [user.workspaceId, request.params.id]);
    if (!video?.rowCount) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
    const { page = 1, pageSize = 20, periodStart, periodEnd } = request.query;
    const start = asDateString(periodStart, 'periodStart');
    const end = asDateString(periodEnd, 'periodEnd');
    requireDateRange(start ?? undefined, end ?? undefined);
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, request.params.id, start, end];
      const base = `FROM material_metrics WHERE workspace_id=$1 AND video_material_id=$2 AND ($3::date IS NULL OR period_end >= $3) AND ($4::date IS NULL OR period_start <= $4)`;
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${fields} ${base} ORDER BY period_start DESC, period_end DESC, captured_at DESC, id DESC LIMIT $5 OFFSET $6`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Params: { id: string }; Body: MetricsBody }>('/api/v1/video-materials/:id/metrics', {
    schema: { params: idParams, body: createSchema },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    if (!isObjectRecord(body.metrics)) throw new HttpError(400, 'INVALID_METRICS', 'metrics must be a JSON object');
    requireDateRange(body.periodStart, body.periodEnd);
    const outcome = await withTransaction(async (client) => {
      const video = await client.query("SELECT 1 FROM video_materials WHERE workspace_id=$1 AND id=$2 FOR SHARE", [user.workspaceId, request.params.id]);
      if (!video.rowCount) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
      const result = await client.query(`INSERT INTO material_metrics(workspace_id,video_material_id,period_start,period_end,metrics)
        VALUES($1,$2,$3::date,$4::date,$5::jsonb)
        ON CONFLICT (video_material_id, period_start, period_end)
        DO UPDATE SET metrics=EXCLUDED.metrics, captured_at=now()
        RETURNING ${fields}`,
        [user.workspaceId, request.params.id, body.periodStart, body.periodEnd, JSON.stringify(body.metrics)]);
      const row = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'material_metrics.upsert', 'video_material', request.params.id, request.requestId);
      return row;
    });
    reply.code(201);
    return ok(request, outcome);
  });
}
