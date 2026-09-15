import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, reviewerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { isRedisConfigured } from '../infrastructure/redis.js';
import { getQueue } from '../infrastructure/jobs/queues.js';
import { loadCampaignSyncContext, setCampaignSyncStatus, resolveCampaignPlatform, upsertCampaignMetrics } from './campaign-sync-service.js';
import { getPlatformAdapter } from '../infrastructure/platform-adapters/index.js';
import { campaignStatuses, campaignTransition, type CampaignStatus, type CampaignCommand } from './campaign-state.js';

const fields = `id, workspace_id AS "workspaceId", name, status, sync_status AS "syncStatus", budget AS "dailyBudget",
  total_budget AS "totalBudget", target_roi AS "targetRoi", start_at AS "startAt", end_at AS "endAt",
  spend, gmv, product_id AS "productId", video_id AS "videoId", ad_account_id AS "adAccountId",
  created_by AS "createdBy", reject_reason AS "rejectReason", platform_code AS "platformCode", source_platform_id AS "sourcePlatformId", metadata,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

const commands = ['submit', 'approve', 'reject', 'launch', 'pause', 'resume', 'complete', 'withdraw', 'fail'] as const satisfies readonly CampaignCommand[];

function roleFor(command: CampaignCommand): string[] {
  return command === 'approve' || command === 'reject' ? reviewerRoles : writerRoles;
}

const createSchema = {
  type: 'object', additionalProperties: false, required: ['productId', 'name', 'dailyBudget'],
  properties: {
    productId: uuidSchema,
    videoId: { anyOf: [uuidSchema, { type: 'null' }] },
    name: { type: 'string', minLength: 1, maxLength: 200 },
    dailyBudget: { type: 'number', minimum: 0 },
    totalBudget: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] },
    targetRoi: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] },
    startAt: { type: 'string', format: 'date-time' },
    endAt: { type: 'string', format: 'date-time' },
    platformCode: { type: 'string', maxLength: 64 },
    sourcePlatformId: uuidSchema,
  },
};

type CreateCampaign = {
  productId: string;
  videoId?: string | null;
  name: string;
  dailyBudget: number;
  totalBudget?: number | null;
  targetRoi?: number | null;
  startAt?: string;
  endAt?: string;
  platformCode?: string;
  sourcePlatformId?: string;
};

type ListQuery = { page: number; pageSize: number; status?: string; productId?: string };

export async function registerCampaignRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateCampaign }>('/api/v1/campaigns', { schema: { body: createSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const product = await client.query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.productId]);
      if (!product.rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      if (body.videoId) {
        const video = await client.query("SELECT 1 FROM video_materials WHERE workspace_id=$1 AND id=$2 AND review_status='approved' FOR SHARE", [user.workspaceId, body.videoId]);
        if (!video.rowCount) throw new HttpError(404, 'VIDEO_NOT_AVAILABLE');
      }
      if (body.startAt && body.endAt && body.endAt < body.startAt) throw new HttpError(400, 'INVALID_DATE_RANGE', 'endAt must not be before startAt');
      const created = await client.query(`INSERT INTO campaigns
        (workspace_id, product_id, video_id, name, budget, total_budget, target_roi, start_at, end_at, created_by, platform_code, source_platform_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        RETURNING ${fields}`,
        [user.workspaceId, body.productId, body.videoId ?? null, body.name.trim(), body.dailyBudget, body.totalBudget ?? null, body.targetRoi ?? null, body.startAt ?? null, body.endAt ?? null, user.id, body.platformCode?.trim() || null, body.sourcePlatformId ?? null]);
      const campaign = created.rows[0];
      await client.query("INSERT INTO campaign_events(campaign_id,actor_user_id,action,to_status) VALUES($1,$2,'created','draft')", [campaign.id, user.id]);
      await audit(client, user.workspaceId, user.id, 'campaign.create', 'campaign', campaign.id, request.requestId);
      return campaign;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: ListQuery }>('/api/v1/campaigns', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties, status: { type: 'string', enum: [...campaignStatuses] }, productId: uuidSchema } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page, pageSize, status, productId } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, status ?? null, productId ?? null];
      const base = 'FROM campaigns WHERE workspace_id=$1 AND ($2::text IS NULL OR status=$2) AND ($3::uuid IS NULL OR product_id=$3)';
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${fields} ${base} ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/campaigns/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${fields} FROM campaigns WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  for (const command of commands) {
    app.post<{ Params: { id: string }; Body: { reason?: string } }>(`/api/v1/campaigns/:id/${command}`, {
      schema: { params: idParams, body: { type: 'object', additionalProperties: false, properties: { reason: { type: 'string', maxLength: 1000 } } } },
    }, async (request) => {
      const user = await workspaceUser(request, roleFor(command));
      const reason = request.body?.reason?.trim();
      const campaign = await withTransaction(async (client) => {
        const found = await client.query(`SELECT ${fields} FROM campaigns WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [request.params.id, user.workspaceId]);
        const current = found.rows[0];
        if (!current) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
        const spec = campaignTransition(current.status as CampaignStatus, command);
        if (!spec) throw new HttpError(409, 'INVALID_TRANSITION', `Campaign cannot move from ${current.status} for ${command}`);
        if (spec.reasonRequired && !reason) throw new HttpError(400, 'REJECT_REASON_REQUIRED', 'reason is required for rejection');
        if (current.status === spec.to) return current;
        const updated = await client.query(`UPDATE campaigns SET status=$3, updated_at=now(),
          reject_reason=CASE WHEN $3='rejected' THEN $4 ELSE reject_reason END
          WHERE id=$1 AND workspace_id=$2 RETURNING ${fields}`,
          [current.id, user.workspaceId, spec.to, reason ?? null]);
        await client.query(`INSERT INTO campaign_events(campaign_id,actor_user_id,action,from_status,to_status,details)
          VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
          [current.id, user.id, spec.event, current.status, spec.to, JSON.stringify(reason ? { reason } : {})]);
        await audit(client, user.workspaceId, user.id, spec.audit, 'campaign', current.id, request.requestId);
        return updated.rows[0];
      });
      return ok(request, campaign);
    });
  }

  app.post<{ Params: { id: string } }>('/api/v1/campaigns/:id/sync', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    if (!isRedisConfigured()) throw new HttpError(503, 'SYNC_UNAVAILABLE', 'Redis is required for asynchronous campaign sync');
    const queue = getQueue('campaign-sync');
    if (!queue) throw new HttpError(503, 'SYNC_UNAVAILABLE', 'Redis is required for asynchronous campaign sync');
    const outcome = await withTransaction(async (client) => {
      const found = await client.query(`SELECT id, platform_code AS "platformCode" FROM campaigns WHERE id=$1 AND workspace_id=$2 FOR SHARE`, [request.params.id, user.workspaceId]);
      const campaign = found.rows[0];
      if (!campaign) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      const job = await queue.add('sync-campaign', {
        campaignId: campaign.id,
        workspaceId: user.workspaceId,
      }, { jobId: `campaign-sync:${campaign.id}` });
      await audit(client, user.workspaceId, user.id, 'campaign.sync_request', 'campaign', campaign.id, request.requestId);
      return { accepted: true, jobId: job.id, campaignId: campaign.id, platformCode: resolveCampaignPlatform(campaign.platformCode) };
    });
    reply.code(202);
    return ok(request, outcome);
  });
}
