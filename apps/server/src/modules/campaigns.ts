import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, reviewerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { isRedisConfigured } from '../infrastructure/redis.js';
import { getQueue } from '../infrastructure/jobs/queues.js';
import { resolveCampaignPlatform } from './campaign-sync-service.js';
import { getPlatformAdapterForWorkspace } from '../infrastructure/platform-adapters/index.js';
import { resolveDouyinMarketingRuntimeConfig } from './settings/api-credentials.js';
import type { CreateCampaignInput } from '../infrastructure/platform-adapters/types.js';
import { processCampaignSyncJob } from '../workers/campaign-sync.js';
import { campaignStatuses, campaignTransition, type CampaignStatus, type CampaignCommand } from './campaign-state.js';
import { completeWorkflowStepForRef } from './workflows.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { publishOutboxEvent } from '../infrastructure/jobs/outbox.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';
import { assertVideoMaterialAvailable } from './material-availability.js';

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
    adAccountId: uuidSchema,
    platformCode: { type: 'string', maxLength: 64 },
    sourcePlatformId: uuidSchema,
    audience: { type: 'object', additionalProperties: true },
    rules: {
      type: "object",
      additionalProperties: true,
      properties: {
        stopLoss: { type: "boolean" },
        autoScale: { type: "boolean" },
        stopLossThreshold: { type: "object", additionalProperties: true },
        autoScaleThreshold: { type: "object", additionalProperties: true },
      },
    },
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
  adAccountId?: string;
  platformCode?: string;
  sourcePlatformId?: string;
  audience?: Record<string, unknown> | null;
  rules?: Record<string, unknown> | null;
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
        await assertVideoMaterialAvailable(client, user.workspaceId, body.videoId, body.productId);
      }
      if (body.startAt && body.endAt && body.endAt < body.startAt) throw new HttpError(400, 'INVALID_DATE_RANGE', 'endAt must not be before startAt');
      let accountPlatform: string | null = null;
      if (body.adAccountId) {
        const account = await client.query<{ platform: string }>("SELECT platform FROM ad_accounts WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.adAccountId]);
        if (!account.rowCount) throw new HttpError(404, 'AD_ACCOUNT_NOT_AVAILABLE');
        accountPlatform = account.rows[0].platform;
      }
      const created = await client.query(`INSERT INTO campaigns
        (workspace_id, product_id, video_id, name, budget, total_budget, target_roi, start_at, end_at, ad_account_id, created_by, platform_code, source_platform_id, metadata)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
        RETURNING ${fields}`,
        [user.workspaceId, body.productId, body.videoId ?? null, body.name.trim(), body.dailyBudget, body.totalBudget ?? null, body.targetRoi ?? null, body.startAt ?? null, body.endAt ?? null, body.adAccountId ?? null, user.id, body.platformCode?.trim() || accountPlatform, body.sourcePlatformId ?? null, JSON.stringify({
          ...(body.rules ? { rules: body.rules } : {}),
          ...(body.audience ? { audience: body.audience } : {}),
        })]);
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

  app.patch<{ Params: { id: string }; Body: Partial<CreateCampaign> }>('/api/v1/campaigns/:id', {
    schema: {
      params: idParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          productId: uuidSchema,
          videoId: { anyOf: [uuidSchema, { type: 'null' }] },
          name: { type: 'string', minLength: 1, maxLength: 200 },
          dailyBudget: { type: 'number', minimum: 0 },
          totalBudget: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] },
          targetRoi: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] },
          startAt: { type: 'string', format: 'date-time' },
          endAt: { type: 'string', format: 'date-time' },
          adAccountId: uuidSchema,
          platformCode: { type: 'string', maxLength: 64 },
          sourcePlatformId: uuidSchema,
          rules: { type: 'object', additionalProperties: true },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const campaign = await withTransaction(async (client) => {
      const found = await client.query(`SELECT ${fields} FROM campaigns WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [request.params.id, user.workspaceId]);
      const current = found.rows[0];
      if (!current) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      if (current.status !== 'draft') throw new HttpError(409, 'CAMPAIGN_NOT_EDITABLE', 'Only draft campaigns can be edited');
      const productId = body.productId ?? current.productId;
      const videoId = body.videoId === undefined ? current.videoId : body.videoId;
      const product = await client.query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, productId]);
      if (!product.rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      if (videoId) {
        await assertVideoMaterialAvailable(client, user.workspaceId, videoId, productId);
      }
      const startAt = body.startAt ?? current.startAt;
      const endAt = body.endAt ?? current.endAt;
      if (startAt && endAt && new Date(endAt) < new Date(startAt)) throw new HttpError(400, 'INVALID_DATE_RANGE', 'endAt must not be before startAt');
      if (body.adAccountId) {
        const account = await client.query("SELECT 1 FROM ad_accounts WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.adAccountId]);
        if (!account.rowCount) throw new HttpError(404, 'AD_ACCOUNT_NOT_AVAILABLE');
      }
      const existingMetadata = typeof current.metadata === 'object' && current.metadata !== null && !Array.isArray(current.metadata) ? current.metadata as Record<string, unknown> : {};
      const nextMetadata = body.rules ? { ...existingMetadata, rules: body.rules } : existingMetadata;
      const updated = await client.query(`UPDATE campaigns SET
          product_id=COALESCE($3::uuid, product_id),
          video_id=$4::uuid,
          name=COALESCE($5, name),
          budget=COALESCE($6, budget),
          total_budget=COALESCE($7, total_budget),
          target_roi=COALESCE($8, target_roi),
          start_at=COALESCE($9, start_at),
          end_at=COALESCE($10, end_at),
          ad_account_id=COALESCE($11::uuid, ad_account_id),
          platform_code=COALESCE($12, platform_code),
          source_platform_id=COALESCE($13::uuid, source_platform_id),
          metadata=$14::jsonb,
          updated_at=now()
        WHERE id=$1 AND workspace_id=$2 RETURNING ${fields}`,
        [current.id, user.workspaceId, body.productId ?? null, videoId, body.name?.trim() ?? null, body.dailyBudget ?? null, body.totalBudget ?? null, body.targetRoi ?? null, body.startAt ?? null, body.endAt ?? null, body.adAccountId ?? null, body.platformCode?.trim() || null, body.sourcePlatformId ?? null, JSON.stringify(nextMetadata)]);
      await client.query(`INSERT INTO campaign_events(campaign_id,actor_user_id,action,from_status,to_status,details) VALUES($1,$2,'draft.updated','draft','draft',$3::jsonb)`, [current.id, user.id, JSON.stringify(body)]);
      await audit(client, user.workspaceId, user.id, 'campaign.update', 'campaign', current.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, campaign);
  });

  app.post<{ Params: { id: string }; Body: { rules: Record<string, unknown> } }>('/api/v1/campaigns/:id/rules', {
    schema: {
      params: idParams,
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['rules'],
        properties: {
          rules: {
            type: 'object',
            additionalProperties: true,
            properties: {
              stopLoss: { type: 'boolean' },
              autoScale: { type: 'boolean' },
              stopLossThreshold: { type: 'object', additionalProperties: true },
              autoScaleThreshold: { type: 'object', additionalProperties: true },
            },
          },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const campaign = await withTransaction(async (client) => {
      const found = await client.query(`SELECT ${fields} FROM campaigns WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [request.params.id, user.workspaceId]);
      const current = found.rows[0];
      if (!current) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      const existing = typeof current.metadata === 'object' && current.metadata !== null && !Array.isArray(current.metadata)
        ? current.metadata as Record<string, unknown>
        : {};
      const existingRules = typeof existing.rules === 'object' && existing.rules !== null && !Array.isArray(existing.rules)
        ? existing.rules as Record<string, unknown>
        : {};
      const nextRules = { ...existingRules, ...request.body.rules };
      const updated = await client.query(`UPDATE campaigns SET metadata=$3::jsonb, updated_at=now() WHERE id=$1 AND workspace_id=$2 RETURNING ${fields}`, [current.id, user.workspaceId, JSON.stringify({ ...existing, rules: nextRules })]);
      await client.query(`INSERT INTO campaign_events(campaign_id,actor_user_id,action,from_status,to_status,details) VALUES($1,$2,'rules.updated',$3,$3,$4::jsonb)`, [current.id, user.id, current.status, JSON.stringify({ rules: nextRules })]);
      await audit(client, user.workspaceId, user.id, 'campaign.rules_update', 'campaign', current.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, campaign);
  });

  for (const command of commands) {
    app.post<{ Params: { id: string }; Body: { reason?: string } }>(`/api/v1/campaigns/:id/${command}`, {
      schema: { params: idParams, body: { type: 'object', additionalProperties: false, properties: { reason: { type: 'string', maxLength: 1000 } } } },
    }, async (request) => {
      const user = await workspaceUser(request, roleFor(command));
      const reason = request.body?.reason?.trim();

      if (command === 'launch' || command === 'pause' || command === 'resume') {
        const campaign = await executePlatformCampaignCommand({
          command,
          campaignId: request.params.id,
          workspaceId: user.workspaceId,
          userId: user.id,
          requestId: request.requestId,
        });
        return ok(request, campaign);
      }

      let committedEvent: Awaited<ReturnType<typeof insertOutboxEvent>> | undefined;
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
        committedEvent = await insertOutboxEvent(client, {
          workspaceId: user.workspaceId,
          topic: outboxTopics.campaigns,
          eventType: outboxEventTypes.campaignStatusChanged,
          idempotencyKey: outboxIdempotencyKey('campaign.status', current.id, spec.to),
          payload: { campaignId: current.id, fromStatus: current.status, toStatus: spec.to, command, reason: reason ?? null },
        });
        return updated.rows[0];
      });
      return ok(request, campaign);
    });
  }

  app.post<{ Params: { id: string } }>('/api/v1/campaigns/:id/sync', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    if (!isRedisConfigured()) {
      const outcome = await processCampaignSyncJob({
        data: {
          campaignId: request.params.id,
          workspaceId: user.workspaceId,
        },
        updateProgress: async () => undefined,
        log: async () => undefined,
      } as never);
      return ok(request, { accepted: true, synchronous: true, result: outcome, campaignId: request.params.id, platformCode: null });
    }
    const queue = getQueue('campaign-sync');
    if (!queue) {
      const outcome = await processCampaignSyncJob({
        data: {
          campaignId: request.params.id,
          workspaceId: user.workspaceId,
        },
        updateProgress: async () => undefined,
        log: async () => undefined,
      } as never);
      return ok(request, { accepted: true, synchronous: true, result: outcome, campaignId: request.params.id, platformCode: null });
    }
    const outcome = await withTransaction(async (client) => {
      const found = await client.query(`SELECT id, platform_code AS "platformCode" FROM campaigns WHERE id=$1 AND workspace_id=$2 FOR SHARE`, [request.params.id, user.workspaceId]);
      const campaign = found.rows[0];
      if (!campaign) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      const platformCode = resolveCampaignPlatform(campaign.platformCode);
      const authorized = await client.query(
        `SELECT 1
           FROM platform_connections
          WHERE workspace_id=$1 AND platform_code=$2
            AND status='active' AND auth_state='authorized'`,
        [user.workspaceId, platformCode],
      );
      if (!authorized.rowCount) throw new HttpError(409, 'PLATFORM_NOT_AUTHORIZED');
      const job = await queue.add('sync-campaign', {
        campaignId: campaign.id,
        workspaceId: user.workspaceId,
      }, { jobId: `campaign-sync:${campaign.id}` });
      await audit(client, user.workspaceId, user.id, 'campaign.sync_request', 'campaign', campaign.id, request.requestId);
      return { accepted: true, jobId: job.id, campaignId: campaign.id, platformCode };
    });
    reply.code(202);
    return ok(request, outcome);
  });
}

export type PlatformCampaignCommand = 'launch' | 'pause' | 'resume';
export type PlatformCampaignActorType = 'user' | 'system' | 'platform';

export type PlatformCampaignContext = {
  campaignId: string;
  workspaceId: string;
  userId: string | null;
  actorType?: PlatformCampaignActorType;
  requestId: string | null;
  command: PlatformCampaignCommand;
  reason?: string | null;
  eventAction?: string;
  auditAction?: string;
  metadataDecision?: Record<string, unknown>;
};

export type CampaignPlatformRow = {
  id: string;
  workspaceId: string;
  status: CampaignStatus;
  platformCode: string | null;
  adAccountId: string | null;
  advertiserId: string | null;
  metadata: Record<string, unknown>;
  name: string;
  dailyBudget: number | null;
  totalBudget: number | null;
  targetRoi: number | null;
  startAt: string | null;
  endAt: string | null;
  productId: string | null;
  videoId: string | null;
  videoExternalId: string | null;
  materialUrl: string | null;
  asset: Record<string, unknown> | null;
};

function metadataRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function optionalFiniteNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function firstRecord(...values: unknown[]): Record<string, unknown> | undefined {
  for (const value of values) {
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  }
  return undefined;
}

function resolveCampaignBid(metadata: Record<string, unknown>, rules: Record<string, unknown>): number | undefined {
  const targeting = metadataRecord(metadata.targeting);
  return optionalFiniteNumber(metadata.bid)
    ?? optionalFiniteNumber(metadata.bidAmount)
    ?? optionalFiniteNumber(targeting.bid)
    ?? optionalFiniteNumber(rules.bid);
}

function externalCampaignId(metadata: unknown): string | undefined {
  const platform = metadataRecord(metadataRecord(metadata).platform);
  const value = platform.externalCampaignId;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function buildCampaignLaunchPayload(current: CampaignPlatformRow): CreateCampaignInput {
  const metadata = metadataRecord(current.metadata);
  const rules = metadataRecord(metadata.rules);
  const targeting = firstRecord(metadata.targeting, metadata.audience);
  const launchPayload: CreateCampaignInput = {
    name: current.name,
    campaignName: current.name,
  };
  if (current.advertiserId) launchPayload.advertiserId = current.advertiserId;
  // 只传递真实存在的业务字段，缺省不伪造平台参数。
  const dailyBudget = optionalFiniteNumber(current.dailyBudget);
  const totalBudget = optionalFiniteNumber(current.totalBudget);
  const targetRoi = optionalFiniteNumber(current.targetRoi);
  const bid = resolveCampaignBid(metadata, rules);
  if (dailyBudget !== undefined) launchPayload.dailyBudget = dailyBudget;
  if (totalBudget !== undefined) launchPayload.totalBudget = totalBudget;
  if (bid !== undefined) launchPayload.bid = bid;
  if (targetRoi !== undefined) launchPayload.targetRoi = targetRoi;
  if (current.videoId) launchPayload.videoId = current.videoId;
  if (current.videoExternalId) launchPayload.videoExternalId = current.videoExternalId;
  if (current.materialUrl) launchPayload.materialUrl = current.materialUrl;
  if (current.asset) launchPayload.asset = current.asset;
  if (targeting) launchPayload.targeting = targeting;
  if (current.startAt) launchPayload.startAt = current.startAt;
  if (current.endAt) launchPayload.endAt = current.endAt;
  if (Object.keys(rules).length > 0) launchPayload.rules = rules;
  return launchPayload;
}

async function loadCampaignPlatformRow(campaignId: string, workspaceId: string) {
  const row = await withTransaction(async (client) => {
    const found = await client.query(
      `SELECT c.id, c.workspace_id AS "workspaceId", c.status, c.platform_code AS "platformCode",
              c.ad_account_id AS "adAccountId", aa.external_account_id AS "advertiserId", c.metadata,
              c.name, c.budget AS "dailyBudget", c.total_budget AS "totalBudget", c.target_roi AS "targetRoi",
              c.start_at AS "startAt", c.end_at AS "endAt", c.product_id AS "productId", c.video_id AS "videoId",
              vm.metadata #>> '{externalId}' AS "videoExternalId",
              COALESCE(a.metadata #>> '{url}', vm.metadata #>> '{url}') AS "materialUrl",
              CASE WHEN a.id IS NULL THEN NULL ELSE jsonb_build_object(
                'id', a.id,
                'storageProvider', a.storage_provider,
                'bucket', a.bucket,
                'objectKey', a.object_key,
                'assetType', a.asset_type,
                'mimeType', a.mime_type,
                'status', a.status,
                'metadata', a.metadata
              ) END AS asset
         FROM campaigns c
         LEFT JOIN ad_accounts aa ON aa.id=c.ad_account_id AND aa.workspace_id=c.workspace_id
         LEFT JOIN video_materials vm ON vm.id=c.video_id AND vm.workspace_id=c.workspace_id
         LEFT JOIN assets a ON a.id=vm.asset_id AND a.workspace_id=c.workspace_id
        WHERE c.id=$1 AND c.workspace_id=$2
        FOR UPDATE OF c`,
      [campaignId, workspaceId],
    );
    return found.rows[0] as CampaignPlatformRow | undefined;
  });
  if (!row) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
  return row;
}

async function markPlatformCommandFailed(campaignId: string, workspaceId: string, expectedStatus: CampaignStatus, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE campaigns
          SET sync_status='failed',
              metadata=jsonb_set(COALESCE(metadata, '{}'::jsonb), '{platform,error}', to_jsonb($3::text), true),
              updated_at=now()
        WHERE id=$1 AND workspace_id=$2 AND status=$4`,
      [campaignId, workspaceId, message, expectedStatus],
    );
  });
}

export async function executePlatformCampaignCommand(context: PlatformCampaignContext) {
  const current = await loadCampaignPlatformRow(context.campaignId, context.workspaceId);
  const spec = campaignTransition(current.status, context.command);
  if (!spec) throw new HttpError(409, 'INVALID_TRANSITION', `Campaign cannot move from ${current.status} for ${context.command}`);
  if (current.status === spec.to) return current;

  if (context.command === 'launch' && !current.adAccountId) {
    throw new HttpError(400, 'AD_ACCOUNT_REQUIRED');
  }
  const platformCode = resolveCampaignPlatform(current.platformCode);

  const authorized = await withTransaction(async (client) => {
    const connection = await client.query(
      `SELECT 1
         FROM platform_connections
        WHERE workspace_id=$1 AND platform_code=$2
          AND status='active' AND auth_state='authorized'`,
      [context.workspaceId, platformCode],
    );
    return Boolean(connection.rowCount);
  });
  if (!authorized) throw new HttpError(409, 'PLATFORM_NOT_AUTHORIZED');

  let advertiserId = current.advertiserId;
  if (context.command === 'launch') {
    const account = await withTransaction(async (client) => {
      const found = await client.query(
        `SELECT platform, external_account_id AS "externalAccountId"
           FROM ad_accounts
          WHERE id=$1 AND workspace_id=$2`,
        [current.adAccountId, context.workspaceId],
      );
      return found.rows[0] as { platform: string; externalAccountId: string | null } | undefined;
    });
    if (!account || account.platform !== platformCode) {
      throw new HttpError(409, 'AD_ACCOUNT_PLATFORM_MISMATCH');
    }
    advertiserId = account.externalAccountId;
  }

  const existingExternalId = externalCampaignId(current.metadata);
  if ((context.command === 'pause' || context.command === 'resume') && !existingExternalId) {
    throw new HttpError(409, 'PLATFORM_CAMPAIGN_NOT_LAUNCHED');
  }

  let adapter;
  try {
    adapter = await getPlatformAdapterForWorkspace(context.workspaceId, platformCode);
  } catch (error) {
    await markPlatformCommandFailed(current.id, context.workspaceId, current.status, error);
    throw error;
  }

  const credentialConfig = platformCode === 'douyin'
    ? await resolveDouyinMarketingRuntimeConfig(context.workspaceId)
    : null;
  const adapterContext = {
    advertiserId: advertiserId ?? undefined,
    campaignId: current.id,
    externalCampaignId: existingExternalId,
    requestId: context.requestId ?? undefined,
    ...(credentialConfig?.enabled ? {
      credentials: {
        baseUrl: credentialConfig.baseUrl,
        appId: credentialConfig.appId,
        secret: credentialConfig.secret,
        accessToken: credentialConfig.accessToken,
        advertiserId: credentialConfig.advertiserId,
        redirectUri: credentialConfig.redirectUri,
      },
    } : {}),
  };

  let external: { campaignId: string; externalId: string; status: string };
  try {
    if (context.command === 'launch') {
      const launchPayload = buildCampaignLaunchPayload(current);
      const launched = await adapter.createCampaign(launchPayload, adapterContext);
      external = { campaignId: launched.campaignId, externalId: launched.externalId, status: launched.status };
    } else if (context.command === 'pause') {
      const paused = await adapter.pauseCampaign(existingExternalId, adapterContext);
      external = { campaignId: paused.campaignId, externalId: paused.externalId, status: paused.status };
    } else {
      const resumed = await adapter.resumeCampaign(existingExternalId, adapterContext);
      external = { campaignId: resumed.campaignId, externalId: resumed.externalId, status: resumed.status };
    }
  } catch (error) {
    await markPlatformCommandFailed(current.id, context.workspaceId, current.status, error);
    throw error;
  }

  let committedEvent: Awaited<ReturnType<typeof insertOutboxEvent>> | undefined;
  const result = await withTransaction(async (client) => {
    const found = await client.query(`SELECT ${fields} FROM campaigns WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [current.id, context.workspaceId]);
    const locked = found.rows[0] as CampaignPlatformRow | undefined;
    if (!locked) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
    const lockedSpec = campaignTransition(locked.status, context.command);
    if (!lockedSpec) throw new HttpError(409, 'INVALID_TRANSITION', `Campaign cannot move from ${locked.status} for ${context.command}`);

    const metadata = metadataRecord(locked.metadata);
    const platform = metadataRecord(metadata.platform);
    const nextMetadata = {
      ...metadata,
      ...(context.metadataDecision
        ? { sync: { ...metadataRecord(metadata.sync), decisions: context.metadataDecision } }
        : {}),
      platform: {
        ...platform,
        platformCode,
        externalCampaignId: external.externalId || external.campaignId,
        status: external.status,
        action: context.command,
        calledAt: new Date().toISOString(),
        error: null,
      },
    };
    const updated = await client.query(
      `UPDATE campaigns
          SET status=$3,
              sync_status='synced',
              metadata=$4::jsonb,
              updated_at=now()
        WHERE id=$1 AND workspace_id=$2
        RETURNING ${fields}`,
      [locked.id, context.workspaceId, lockedSpec.to, JSON.stringify(nextMetadata)],
    );
    await client.query(
      `INSERT INTO campaign_events(campaign_id,actor_user_id,actor_type,action,from_status,to_status,details)
       VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [
        locked.id,
        context.userId,
        context.actorType ?? 'user',
        context.eventAction ?? lockedSpec.event,
        locked.status,
        lockedSpec.to,
        JSON.stringify({
          platformCode,
          externalCampaignId: external.externalId,
          platformStatus: external.status,
          reason: context.reason ?? null,
          metadataDecision: context.metadataDecision ?? null,
        }),
      ],
    );
    const auditAction = context.auditAction ?? lockedSpec.audit;
    if (context.userId) {
      await audit(client, context.workspaceId, context.userId, auditAction, 'campaign', locked.id, context.requestId ?? '');
    } else {
      await client.query(
        `INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,request_id,result,details)
         VALUES($1,NULL,$2,'campaign',$3,$4,'success',$5::jsonb)`,
        [
          context.workspaceId,
          auditAction,
          locked.id,
          context.requestId ?? null,
          JSON.stringify({
            actorType: context.actorType ?? 'system',
            fromStatus: locked.status,
            toStatus: lockedSpec.to,
            reason: context.reason ?? null,
            externalCampaignId: external.externalId || external.campaignId,
            platformStatus: external.status,
          }),
        ],
      );
    }
    committedEvent = await insertOutboxEvent(client, {
      workspaceId: context.workspaceId,
      topic: outboxTopics.campaigns,
      eventType: context.command === 'launch'
        ? outboxEventTypes.campaignLaunched
        : context.command === 'pause'
          ? outboxEventTypes.campaignPaused
          : outboxEventTypes.campaignResumed,
      idempotencyKey: outboxIdempotencyKey('campaign.platform', locked.id, context.command, external.externalId),
      payload: {
        campaignId: locked.id,
        platformCode,
        externalCampaignId: external.externalId || external.campaignId,
        command: context.command,
        fromStatus: locked.status,
        toStatus: lockedSpec.to,
      },
    });
    if (context.command === 'launch') {
      await completeWorkflowStepForRef(client, {
        workspaceId: context.workspaceId,
        stepType: 'adflow',
        campaignId: locked.id,
        outputRefs: { campaignId: locked.id, status: lockedSpec.to },
      });
    }
    return updated.rows[0];
  });
  if (committedEvent) await publishOutboxEvent(committedEvent);
  return result;
}

export type CampaignBudgetAdjustmentContext = {
  campaignId: string;
  workspaceId: string;
  nextBudget: number;
  userId?: string | null;
  actorType?: PlatformCampaignActorType;
  requestId?: string | null;
  reason?: string | null;
  metadataDecision?: Record<string, unknown>;
  auditAction?: string;
};

/**
 * 自动放量的可复用业务命令：先调用平台更新预算，再在本地锁定并落库。
 * campaign-sync-service 只能调用此函数，不得直接 UPDATE 任意状态或预算。
 */
export async function executeCampaignBudgetAdjustmentCommand(context: CampaignBudgetAdjustmentContext) {
  const current = await loadCampaignPlatformRow(context.campaignId, context.workspaceId);
  if (current.status !== 'active') {
    throw new HttpError(409, 'INVALID_TRANSITION', `Campaign cannot adjust budget from ${current.status}`);
  }
  if (!Number.isFinite(context.nextBudget) || context.nextBudget <= 0) {
    throw new HttpError(400, 'INVALID_BUDGET', 'nextBudget must be a positive number');
  }
  const platformCode = resolveCampaignPlatform(current.platformCode);
  const authorized = await withTransaction(async (client) => {
    const connection = await client.query(
      `SELECT 1
         FROM platform_connections
        WHERE workspace_id=$1 AND platform_code=$2
          AND status='active' AND auth_state='authorized'`,
      [context.workspaceId, platformCode],
    );
    return Boolean(connection.rowCount);
  });
  if (!authorized) throw new HttpError(409, 'PLATFORM_NOT_AUTHORIZED');

  const externalCampaign = externalCampaignId(current.metadata);
  if (!externalCampaign) throw new HttpError(409, 'PLATFORM_CAMPAIGN_NOT_LAUNCHED');
  const credentialConfig = platformCode === 'douyin'
    ? await resolveDouyinMarketingRuntimeConfig(context.workspaceId)
    : null;
  const adapterContext = {
    advertiserId: current.advertiserId ?? undefined,
    campaignId: current.id,
    externalCampaignId: externalCampaign,
    requestId: context.requestId ?? undefined,
    ...(credentialConfig?.enabled ? {
      credentials: {
        baseUrl: credentialConfig.baseUrl,
        appId: credentialConfig.appId,
        secret: credentialConfig.secret,
        accessToken: credentialConfig.accessToken,
        advertiserId: credentialConfig.advertiserId,
        redirectUri: credentialConfig.redirectUri,
      },
    } : {}),
  };
  let externalStatus: string;
  try {
    const adapter = await getPlatformAdapterForWorkspace(context.workspaceId, platformCode);
    const result = await adapter.updateCampaignBudget(externalCampaign, context.nextBudget, adapterContext);
    externalStatus = result.status;
  } catch (error) {
    await markPlatformCommandFailed(current.id, context.workspaceId, current.status, error);
    throw error;
  }

  return withTransaction(async (client) => {
    const found = await client.query(`SELECT ${fields} FROM campaigns WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [current.id, context.workspaceId]);
    const locked = found.rows[0] as CampaignPlatformRow | undefined;
    if (!locked) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
    if (locked.status !== 'active') {
      throw new HttpError(409, 'INVALID_TRANSITION', `Campaign cannot adjust budget from ${locked.status}`);
    }
    const metadata = metadataRecord(locked.metadata);
    const platform = metadataRecord(metadata.platform);
    const nextMetadata = {
      ...metadata,
      ...(context.metadataDecision
        ? { sync: { ...metadataRecord(metadata.sync), decisions: context.metadataDecision } }
        : {}),
      platform: {
        ...platform,
        platformCode,
        externalCampaignId: externalCampaign,
        status: externalStatus,
        action: 'auto_scale',
        calledAt: new Date().toISOString(),
        error: null,
      },
    };
    const previousBudget = optionalFiniteNumber(locked.dailyBudget);
    const updated = await client.query(
      `UPDATE campaigns
          SET budget=$3::numeric,
              sync_status='synced',
              metadata=$4::jsonb,
              updated_at=now()
        WHERE id=$1 AND workspace_id=$2
        RETURNING ${fields}`,
      [locked.id, context.workspaceId, context.nextBudget, JSON.stringify(nextMetadata)],
    );
    await client.query(
      `INSERT INTO campaign_events(campaign_id,actor_user_id,actor_type,action,from_status,to_status,details)
       VALUES($1,$2,$3,'auto_scaled',$4,$5,$6::jsonb)`,
      [
        locked.id,
        context.userId ?? null,
        context.actorType ?? 'system',
        locked.status,
        locked.status,
        JSON.stringify({
          rule: 'autoScale',
          previousBudget,
          nextBudget: context.nextBudget,
          externalActionStatus: externalStatus,
          reason: context.reason ?? null,
        }),
      ],
    );
    const auditAction = context.auditAction ?? 'campaign.rule.auto_scale';
    if (context.userId) {
      await audit(client, context.workspaceId, context.userId, auditAction, 'campaign', locked.id, context.requestId ?? '');
    } else {
      await client.query(
        `INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,request_id,result,details)
         VALUES($1,NULL,$2,'campaign',$3,$4,'success',$5::jsonb)`,
        [
          context.workspaceId,
          auditAction,
          locked.id,
          context.requestId ?? null,
          JSON.stringify({
            actorType: context.actorType ?? 'system',
            previousBudget,
            nextBudget: context.nextBudget,
            externalActionStatus: externalStatus,
            reason: context.reason ?? null,
          }),
        ],
      );
    }
    return updated.rows[0];
  });
}
