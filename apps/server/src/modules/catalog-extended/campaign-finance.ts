import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, idParams, pageProperties, pageResult, audit } from '../../infrastructure/http.js';
import { ok } from '../../types.js';
import { asDateString, requireDateRange, isObjectRecord } from './shared.js';
import { updateCampaignFromMetrics } from '../campaign-sync-service.js';

const budgetFields = `id, workspace_id AS "workspaceId", campaign_id AS "campaignId", channel, amount::float AS amount,
  spent::float AS spent, start_at AS "startAt", end_at AS "endAt", status,
  created_at AS "createdAt", updated_at AS "updatedAt"`;
const metricFields = `id, workspace_id AS "workspaceId", campaign_id AS "campaignId",
  period_start AS "periodStart", period_end AS "periodEnd", metrics, source, status,
  captured_at AS "capturedAt"`;

const budgetCreateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['channel', 'amount'],
  properties: {
    channel: { type: 'string', minLength: 1, maxLength: 120 },
    amount: { type: 'number', minimum: 0 },
    spent: { type: 'number', minimum: 0 },
    startAt: { type: 'string', format: 'date-time' },
    endAt: { type: 'string', format: 'date-time' },
    status: { type: 'string', enum: ['active', 'paused', 'closed'] },
  },
};

type BudgetBody = { channel: string; amount: number; spent?: number; startAt?: string; endAt?: string; status?: 'active' | 'paused' | 'closed' };
type ListQuery = { page: number; pageSize: number };
type MetricQuery = { page: number; pageSize: number; periodStart?: string; periodEnd?: string };
type MetricBody = { periodStart: string; periodEnd: string; metrics: Record<string, unknown>; source?: string; status?: 'realtime' | 'delayed' | 'estimated' | 'final' };

export async function registerCampaignFinanceRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string }; Querystring: ListQuery }>('/api/v1/campaigns/:id/budgets', {
    schema: { params: idParams, querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties } } },
  }, async (request) => {
    const user = await workspaceUser(request);
    const campaign = await query('SELECT 1 FROM campaigns WHERE workspace_id=$1 AND id=$2', [user.workspaceId, request.params.id]);
    if (!campaign?.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
    const { page = 1, pageSize = 20 } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query('SELECT count(*) FROM budgets WHERE workspace_id=$1 AND campaign_id=$2', [user.workspaceId, request.params.id]);
      const rows = await client.query(`SELECT ${budgetFields} FROM budgets WHERE workspace_id=$1 AND campaign_id=$2 ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`, [user.workspaceId, request.params.id, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Params: { id: string }; Body: BudgetBody }>('/api/v1/campaigns/:id/budgets', {
    schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['channel', 'amount'], properties: budgetCreateSchema.properties } },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    if (body.startAt && body.endAt && body.endAt < body.startAt) throw new HttpError(400, 'INVALID_DATE_RANGE', 'endAt must not be before startAt');
    const outcome = await withTransaction(async (client) => {
      const campaign = await client.query("SELECT 1 FROM campaigns WHERE workspace_id=$1 AND id=$2 FOR SHARE", [user.workspaceId, request.params.id]);
      if (!campaign.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      const result = await client.query(`INSERT INTO budgets(workspace_id,campaign_id,channel,amount,spent,start_at,end_at,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${budgetFields}`,
        [user.workspaceId, request.params.id, body.channel.trim(), body.amount, body.spent ?? 0, body.startAt ?? null, body.endAt ?? null, body.status ?? 'active']);
      const row = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'campaign_budget.create', 'campaign', request.params.id, request.requestId);
      return row;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Params: { id: string }; Querystring: MetricQuery }>('/api/v1/campaigns/:id/metrics', {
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
    const campaign = await query('SELECT 1 FROM campaigns WHERE workspace_id=$1 AND id=$2', [user.workspaceId, request.params.id]);
    if (!campaign?.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
    const { page = 1, pageSize = 20, periodStart, periodEnd } = request.query;
    const start = asDateString(periodStart, 'periodStart');
    const end = asDateString(periodEnd, 'periodEnd');
    requireDateRange(start ?? undefined, end ?? undefined);
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, request.params.id, start, end];
      const base = `FROM campaign_metrics WHERE workspace_id=$1 AND campaign_id=$2 AND ($3::date IS NULL OR period_end >= $3) AND ($4::date IS NULL OR period_start <= $4)`;
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${metricFields} ${base} ORDER BY period_start DESC, period_end DESC, captured_at DESC, id DESC LIMIT $5 OFFSET $6`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Params: { id: string }; Body: MetricBody }>('/api/v1/campaigns/:id/metrics', {
    schema: {
      params: idParams,
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['periodStart', 'periodEnd', 'metrics'],
        properties: {
          periodStart: { type: 'string', format: 'date' },
          periodEnd: { type: 'string', format: 'date' },
          metrics: { type: 'object' },
          source: { type: 'string', maxLength: 120 },
          status: { type: 'string', enum: ['realtime', 'delayed', 'estimated', 'final'] },
        },
      },
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    if (!isObjectRecord(body.metrics)) throw new HttpError(400, 'INVALID_METRICS', 'metrics must be a JSON object');
    requireDateRange(body.periodStart, body.periodEnd);
    const outcome = await withTransaction(async (client) => {
      const campaign = await client.query("SELECT 1 FROM campaigns WHERE workspace_id=$1 AND id=$2 FOR SHARE", [user.workspaceId, request.params.id]);
      if (!campaign.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      const result = await client.query(`INSERT INTO campaign_metrics(workspace_id,campaign_id,period_start,period_end,metrics,source,status)
        VALUES($1,$2,$3::date,$4::date,$5::jsonb,$6,$7)
        ON CONFLICT (campaign_id, period_start, period_end)
        DO UPDATE SET metrics=EXCLUDED.metrics, source=EXCLUDED.source, status=EXCLUDED.status, captured_at=now()
        RETURNING ${metricFields}`,
        [user.workspaceId, request.params.id, body.periodStart, body.periodEnd, JSON.stringify(body.metrics), body.source ?? 'internal', body.status ?? 'estimated']);
      const row = result.rows[0];
      await updateCampaignFromMetrics(client, user.workspaceId, request.params.id, body.metrics);
      await audit(client, user.workspaceId, user.id, 'campaign_metrics.upsert', 'campaign', request.params.id, request.requestId);
      return row;
    });
    reply.code(201);
    return ok(request, outcome);
  });
}
