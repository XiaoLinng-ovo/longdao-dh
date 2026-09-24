import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, reviewerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { ok } from '../types.js';
import { completeWorkflowStepForRef } from './workflows.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { publishOutboxEvent } from '../infrastructure/jobs/outbox.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';

type ListQuery = { page: number; pageSize: number; reviewStatus?: string; productId?: string; productIds?: string; platform?: string; keyword?: string; sort?: string; duration?: string; period?: string; creatorLevel?: string };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readProductIdMapping(): Record<string, string> {
  const raw = process.env.PRODUCT_SELECTION_PRODUCT_ID_MAP?.trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('mapping must be a JSON object');
    }
    const mapping: Record<string, string> = {};
    for (const [sourceId, targetId] of Object.entries(parsed)) {
      if (typeof targetId !== 'string' || !uuidPattern.test(targetId)) {
        throw new Error(`mapping for ${sourceId} must be a UUID`);
      }
      mapping[sourceId] = targetId;
    }
    return mapping;
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid JSON';
    throw new HttpError(500, 'INVALID_PRODUCT_ID_MAP', `PRODUCT_SELECTION_PRODUCT_ID_MAP 配置无效：${detail}`);
  }
}

function resolveProductIds(rawProductIds: string | undefined): { ids: string[]; unresolved: string[] } {
  const sourceIds = rawProductIds ? rawProductIds.split(',').map((id) => id.trim()).filter(Boolean) : [];
  if (!sourceIds.length) return { ids: [], unresolved: [] };
  const mapping = readProductIdMapping();
  const ids: string[] = [];
  const unresolved: string[] = [];
  for (const sourceId of sourceIds) {
    if (uuidPattern.test(sourceId)) ids.push(sourceId);
    else if (mapping[sourceId]) ids.push(mapping[sourceId]);
    else unresolved.push(sourceId);
  }
  return { ids: [...new Set(ids)], unresolved: [...new Set(unresolved)] };
}


type PreviewAssetRow = {
  id: string;
  bucket?: string | null;
  objectKey?: string | null;
  mimeType?: string | null;
};

/** 为生成类素材签发临时预览链接；对象存储未配置时静默跳过，不影响列表。 */
async function attachPreviewUrls<T extends { id: string; assetId?: string | null; metadata?: unknown }>(rows: T[]): Promise<T[]> {
  const storage = getObjectStorage();
  if (!rows.length || !storage.isConfigured()) return rows;
  const assetIds = [...new Set(rows.map((row) => row.assetId).filter((id): id is string => Boolean(id && uuidPattern.test(id))))];
  if (!assetIds.length) return rows;
  try {
    const assets = await query<PreviewAssetRow>(
      'SELECT id, bucket, object_key AS "objectKey", mime_type AS "mimeType" FROM assets WHERE id = ANY($1::uuid[])',
      [assetIds],
    );
    const candidates = (assets?.rows ?? []).filter((row) => row.bucket && row.objectKey && row.mimeType?.startsWith('video/'));
    // 只对真实存在的对象签发预览链接，避免历史失效对象在前端播放时返回 404。
    const existence = new Map<string, boolean>();
    await Promise.all(candidates.map(async (row) => {
      existence.set(row.id, await storage.headObject(row.bucket as string, row.objectKey as string).catch(() => false));
    }));
    const byId = new Map(candidates.filter((row) => existence.get(row.id)).map((row) => [row.id, row]));
    await Promise.all(rows.map(async (row) => {
      const asset = row.assetId ? byId.get(row.assetId) : undefined;
      if (!asset?.bucket || !asset.objectKey) return;
      try {
        const signed = await storage.createDownloadUrl(asset.bucket, asset.objectKey, 3600);
        (row as T & { sourceUrl?: string }).sourceUrl = signed.url;
      } catch {
        // ignore per-row signing failures
      }
    }));
  } catch {
    return rows;
  }
  return rows;
}

const fields = `id, workspace_id AS "workspaceId", product_id AS "productId", asset_id AS "assetId", title,
  creator_name AS "creatorName", source_platform AS platform, views,
  conversion_rate::float AS "conversionRate", duration_seconds AS "durationSeconds",
  review_status AS "reviewStatus",
  (ROUND((LEAST(COALESCE(views,0)::float / 500000.0, 100.0) * 40 + LEAST(COALESCE(conversion_rate,0)::float, 15.0) / 15.0 * 35 + CASE WHEN duration_seconds BETWEEN 20 AND 40 THEN 25 WHEN duration_seconds BETWEEN 15 AND 20 OR duration_seconds BETWEEN 40 AND 50 THEN 20 ELSE 10 END)::numeric, 0)) AS score,
  (CASE WHEN COALESCE(metadata->>'copyrightStatus', 'unknown') IN ('safe','review','risk','unknown') THEN COALESCE(metadata->>'copyrightStatus', 'unknown') ELSE 'unknown' END) AS copyrightStatus,
  COALESCE(metadata->>'copyrightHint', '') AS copyrightHint,
  metadata, created_at AS "createdAt", updated_at AS "updatedAt"`;

const createSchema = {
  type: 'object', additionalProperties: false, required: ['assetId', 'title'],
  properties: {
    assetId: uuidSchema,
    productId: uuidSchema,
    title: { type: 'string', minLength: 1, maxLength: 255 },
    sourcePlatform: { type: 'string', maxLength: 80 },
    creatorName: { type: 'string', maxLength: 120 },
    views: { type: 'integer', minimum: 0 },
    conversionRate: { type: 'number', minimum: 0 },
    durationSeconds: { type: 'integer', minimum: 0 },
  },
};

const reviewSchema = {
  type: 'object', additionalProperties: false,
  properties: { reason: { type: 'string', maxLength: 1000 } },
};

type CreateMaterial = {
  assetId: string; productId?: string; title: string; sourcePlatform?: string; creatorName?: string;
  views?: number; conversionRate?: number; durationSeconds?: number;
};

export async function registerVideoMaterialRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateMaterial }>('/api/v1/video-materials', { schema: { body: createSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const asset = await client.query("SELECT 1 FROM assets WHERE workspace_id=$1 AND id=$2 AND status='ready' AND deleted_at IS NULL FOR SHARE", [user.workspaceId, body.assetId]);
      if (!asset.rowCount) throw new HttpError(404, 'ASSET_NOT_FOUND');
      if (body.productId) {
        const product = await client.query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.productId]);
        if (!product.rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      }
      const result = await client.query(`INSERT INTO video_materials (workspace_id, asset_id, product_id, title, source_platform, creator_name, views, conversion_rate, duration_seconds)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${fields}`,
        [user.workspaceId, body.assetId, body.productId ?? null, body.title.trim(), body.sourcePlatform ?? null, body.creatorName ?? null, body.views ?? 0, body.conversionRate ?? 0, body.durationSeconds ?? 0]);
      const material = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'video_material.create', 'video_material', material.id, request.requestId);
      return material;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: ListQuery }>('/api/v1/video-materials', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties, reviewStatus: { type: 'string', enum: ['pending', 'approved', 'rejected'] }, productId: uuidSchema, productIds: { type: 'string' }, platform: { type: 'string' }, keyword: { type: 'string' }, sort: { type: 'string', enum: ['rank', 'views', 'conversion'] }, duration: { type: 'string', enum: ['15秒以内', '15-30秒', '30-60秒', '60秒以上'] }, period: { type: 'string', enum: ['近7天', '近15天'] }, creatorLevel: { type: 'string', enum: ['全部达人', '头部达人', '腰部达人', '素人博主'] } } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, reviewStatus, productId, productIds, platform, keyword, sort = 'rank', duration, period, creatorLevel } = request.query;
    const resolvedProductIds = resolveProductIds(productIds);
    if (resolvedProductIds.unresolved.length) {
      throw new HttpError(409, 'PRODUCT_SELECTION_MAPPING_REQUIRED', `当前选品商品尚未关联平台商品，无法查询短视频素材。请配置 PRODUCT_SELECTION_PRODUCT_ID_MAP，待关联商品：${resolvedProductIds.unresolved.join('、')}`);
    }
    const parsedProductIds = resolvedProductIds.ids;
    const durationPredicate = duration === '15秒以内'
      ? 'duration_seconds <= 15'
      : duration === '15-30秒'
        ? '(duration_seconds > 15 AND duration_seconds <= 30)'
        : duration === '30-60秒'
          ? '(duration_seconds > 30 AND duration_seconds <= 60)'
          : duration === '60秒以上'
            ? 'duration_seconds > 60'
            : null;
    const orderBy = sort === 'views'
      ? 'views DESC, conversion_rate DESC, created_at DESC, id DESC'
      : sort === 'conversion'
        ? 'conversion_rate DESC, views DESC, created_at DESC, id DESC'
        : 'views DESC, conversion_rate DESC, created_at DESC, id DESC';
    const periodPredicate = period === '近7天'
      ? "created_at >= now() - interval '7 days'"
      : period === '近15天'
        ? "created_at >= now() - interval '15 days'"
        : null;
    const creatorLevelPredicate = creatorLevel && creatorLevel !== '全部达人'
      ? "metadata->>'creatorLevel' = $9"
      : '$9::text IS NULL';
    const values: unknown[] = [user.workspaceId, reviewStatus ?? null, productId ?? null, parsedProductIds, platform ?? null, keyword ?? null, duration ?? null, period ?? null, creatorLevel ?? null];
    const base = `FROM video_materials WHERE workspace_id=$1 AND ($2::text IS NULL OR review_status=$2) AND ($3::uuid IS NULL OR product_id=$3) AND ($4::uuid[] IS NULL OR cardinality($4::uuid[]) = 0 OR product_id = ANY($4::uuid[])) AND ($5::text IS NULL OR source_platform=$5) AND ($6::text IS NULL OR title ILIKE '%'||$6||'%' OR creator_name ILIKE '%'||$6||'%') AND ($7::text IS NULL OR ${durationPredicate ?? 'TRUE'}) AND ($8::text IS NULL OR ${periodPredicate ?? 'TRUE'}) AND (${creatorLevelPredicate ?? 'TRUE'})`;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if (parsedProductIds.length) {
        const products = await client.query<{ id: string }>(
          "SELECT id::text AS id FROM products WHERE workspace_id=$1 AND status='active' AND id = ANY($2::uuid[])",
          [user.workspaceId, parsedProductIds],
        );
        const found = new Set(products.rows.map((row) => row.id));
        const missing = parsedProductIds.filter((id) => !found.has(id));
        if (missing.length) {
          throw new HttpError(404, 'PRODUCT_SELECTION_PRODUCT_NOT_FOUND', `已关联的选品商品在当前工作空间不存在或已停用，无法查询短视频素材：${missing.join('、')}`);
        }
      }
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${fields} ${base} ORDER BY ${orderBy} LIMIT $10 OFFSET $11`, [...values, pageSize, (page - 1) * pageSize]);
      const itemsWithPreview = await attachPreviewUrls(rows.rows);
      return pageResult(itemsWithPreview, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/video-materials/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${fields} FROM video_materials WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  app.post<{ Params: { id: string }; Body: { score?: number; copyrightStatus?: 'safe' | 'review' | 'risk' | 'unknown'; copyrightHint?: string } }>('/api/v1/video-materials/:id/enrich', {
    schema: {
      params: idParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          score: { type: 'integer', minimum: 0, maximum: 100 },
          copyrightStatus: { type: 'string', enum: ['safe', 'review', 'risk', 'unknown'] },
          copyrightHint: { type: 'string', maxLength: 1000 },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const result = await withTransaction(async (client) => {
      const found = await client.query('SELECT views, conversion_rate AS "conversionRate", duration_seconds AS "durationSeconds", metadata FROM video_materials WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [user.workspaceId, request.params.id]);
      const material = found.rows[0];
      if (!material) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
      const views = Number(material.views ?? 0);
      const conversionRate = Number(material.conversionRate ?? 0);
      const durationSeconds = Number(material.durationSeconds ?? 0);
      const rawMetadata = material.metadata && typeof material.metadata === 'object' ? material.metadata : {};
      const existingScore = typeof request.body.score === 'number' ? request.body.score : Number(rawMetadata.score ?? 0);
      const autoScore = Math.min(100, Math.round(
        Math.min(views / 500000, 1) * 40 +
        Math.min(conversionRate / 15, 1) * 35 +
        (durationSeconds >= 20 && durationSeconds <= 40 ? 25 : durationSeconds >= 15 && durationSeconds <= 50 ? 20 : 10)
      ));
      const score = typeof request.body.score === 'number' ? request.body.score : Math.max(existingScore || autoScore, autoScore);
      const copyrightStatus = request.body.copyrightStatus ?? rawMetadata.copyrightStatus ?? 'unknown';
      const copyrightHint = typeof request.body.copyrightHint === 'string' ? request.body.copyrightHint.trim() : rawMetadata.copyrightHint ?? '';
      const updated = await client.query(
        'UPDATE video_materials SET updated_at=now(), metadata=jsonb_set(jsonb_set(metadata, \'{score}\', to_jsonb($3::int), true), \'{copyrightStatus}\', to_jsonb($4::text), true) WHERE workspace_id=$1 AND id=$2 RETURNING ' + fields,
        [user.workspaceId, request.params.id, score, copyrightStatus],
      );
      const row = updated.rows[0];
      if (copyrightHint) {
        await client.query(
          'UPDATE video_materials SET metadata=jsonb_set(metadata, \'{copyrightHint}\', to_jsonb($3::text), true) WHERE workspace_id=$1 AND id=$2',
          [user.workspaceId, request.params.id, copyrightHint],
        );
      }
      await audit(client, user.workspaceId, user.id, 'video_material.enrich', 'video_material', row.id, request.requestId);
      return row;
    });
    return ok(request, result);
  });

  for (const command of ['approve', 'reject'] as const) {
    app.post<{ Params: { id: string }; Body: { reason?: string } }>(`/api/v1/video-materials/:id/${command}`, { schema: { params: idParams, body: reviewSchema } }, async (request) => {
      const target = command === 'reject' ? reviewerRoles : reviewerRoles;
      const user = await workspaceUser(request, target);
      const reason = request.body?.reason?.trim();
      if (command === 'reject' && !reason) throw new HttpError(400, 'REJECT_REASON_REQUIRED', 'reason is required for rejection');
      let committedEvent: Awaited<ReturnType<typeof insertOutboxEvent>> | undefined;
      const material = await withTransaction(async (client) => {
        const found = await client.query(`SELECT ${fields} FROM video_materials WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [request.params.id, user.workspaceId]);
        const current = found.rows[0];
        if (!current) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
        if (current.reviewStatus !== 'pending') throw new HttpError(409, 'INVALID_TRANSITION', `Material is already ${current.reviewStatus}`);
        if (command === 'approve') {
          // 平台同步写入的占位资产 / 0 字节对象不是可用素材，禁止审核通过进入后续链路。
          const assetRow = await client.query(
            `SELECT a.status, a.byte_size AS "byteSize", COALESCE((a.metadata->>'requiresIngest')::boolean, false) AS "requiresIngest"
               FROM assets a WHERE a.id=$1 AND a.workspace_id=$2 AND a.deleted_at IS NULL`,
            [current.assetId, user.workspaceId],
          );
          const asset = assetRow.rows[0] as { status: string; byteSize: string | number; requiresIngest: boolean } | undefined;
          if (!asset || asset.status !== 'ready' || Number(asset.byteSize) <= 0 || asset.requiresIngest) {
            throw new HttpError(409, 'MATERIAL_ASSET_NOT_READY', '素材对象尚未真实入库，不能审核通过');
          }
        }
        const updated = await client.query(`UPDATE video_materials SET review_status=$3, updated_at=now(),
          metadata=CASE
            WHEN $4::text IS NULL THEN metadata
            ELSE jsonb_set(metadata, '{rejectReason}', to_jsonb($4::text), true)
          END
          WHERE id=$1 AND workspace_id=$2 RETURNING ${fields}`,
          [current.id, user.workspaceId, command === 'approve' ? 'approved' : 'rejected', reason ?? null]);
        await audit(client, user.workspaceId, user.id, command === 'approve' ? 'video_material.approve' : 'video_material.reject', 'video_material', current.id, request.requestId);
        committedEvent = await insertOutboxEvent(client, {
          workspaceId: user.workspaceId,
          topic: outboxTopics.videoMaterials,
          eventType: command === 'approve' ? outboxEventTypes.materialApproved : outboxEventTypes.materialRejected,
          idempotencyKey: outboxIdempotencyKey(command === 'approve' ? 'material.approved' : 'material.rejected', current.id),
          payload: {
            videoMaterialId: current.id,
            productId: current.productId ?? null,
            assetId: current.assetId ?? null,
            reviewStatus: command === 'approve' ? 'approved' : 'rejected',
            reason: reason ?? null,
          },
        });
        if (command === 'approve') {
          await completeWorkflowStepForRef(client, {
            workspaceId: user.workspaceId,
            stepType: 'video',
            videoId: current.id,
            outputRefs: { videoId: current.id, reviewStatus: 'approved' },
          });
        }
        return updated.rows[0];
      });
      return ok(request, material);
    });
  }
}
