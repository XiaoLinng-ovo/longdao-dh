import { loadSelectionVideoContext } from './video-selection-context.js';
import { resolveSharedVideo, sharedCatalogueEnabled, sharedCatalogueWorkspaceId } from './product-selection/shared-catalogue.js';
import { compareVideoMaterials, scoreVideoMaterial, scoreVideoPool } from './video-scoring.js';
import type { FastifyInstance } from 'fastify';
import { archiveMaterial } from './resource-center-service.js';
import { commitUploadAttempt,uploadAttemptId,type UploadAttempt } from './resource-upload-attempt.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, reviewerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { ok } from '../types.js';
import { completeWorkflowStepForRef } from './workflows.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { publishOutboxEvent } from '../infrastructure/jobs/outbox.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';
import { createDownloadBatch, findPreviewDownloadBatch, getDownloadBatch } from './video-download-service.js';
import { projectCsvVideo } from './product-selection/csv-periods.js';
import { assertVideoAssetAvailable } from './material-availability.js';
import { sendMediaPreview, type PreviewObject } from '../infrastructure/media-response.js';
import { cacheRemoteVideoCover, CoverCacheWriteError } from './video-cover-cache.js';
import { CoverSourceError } from './video-cover-source.js';

type ListQuery = { page: number; pageSize: number; reviewStatus?: string; productId?: string; productIds?: string; platform?: string; keyword?: string; sort?: string; duration?: string; period?: string; creatorLevel?: string };
type ListMaterial = { id: string; workspaceId: string; productId: string | null; assetId: string | null; title: string;
  creatorName: string | null; views: number; conversionRate: number; durationSeconds: number;
  platform: string | null; reviewStatus: string; metadata: Record<string, unknown>; createdAt: string | Date; previewUrl?: string };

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
  workspaceId: string;
  id: string;
  bucket?: string | null;
  objectKey?: string | null;
  mimeType?: string | null;
  metadata?: Record<string, unknown>;
};

type CoverMaterialRow = {
  id: string;
  workspaceId: string;
  sourceCoverUrl: string | null;
  bucket: string | null;
  objectKey: string | null;
  mimeType: string | null;
};

/** Attach protected preview routes only to assets owned by each material's workspace. */
async function attachPreviewUrls<T extends { id: string; workspaceId?: string; assetId?: string | null; metadata?: unknown }>(rows: T[], rescore = true): Promise<T[]> {
  if (rescore) rows = rows.map((row) => scoreVideoMaterial(row));
  const storage = getObjectStorage();
  if (!rows.length || !storage.isConfigured()) return rows;
  const metadataOf = (row: T): Record<string, unknown> => row.metadata && typeof row.metadata === 'object' ? row.metadata as Record<string, unknown> : {};
  const coverIdOf = (row: T) => typeof metadataOf(row).coverAssetId === 'string' ? metadataOf(row).coverAssetId as string : undefined;
  const assetIds = [...new Set(rows.flatMap(row => [row.assetId, coverIdOf(row)]).filter((id): id is string => Boolean(id && uuidPattern.test(id))))];
  if (!assetIds.length) return rows;
  try {
    const assets = await query<PreviewAssetRow>(
      "SELECT id, workspace_id AS \"workspaceId\", bucket, object_key AS \"objectKey\", mime_type AS \"mimeType\", metadata FROM assets WHERE id = ANY($1::uuid[]) AND status='ready' AND deleted_at IS NULL AND byte_size>0",
      [assetIds],
    );
    const candidates = (assets?.rows ?? []).filter(asset => asset.bucket && asset.objectKey && (asset.mimeType?.startsWith('video/') || asset.mimeType?.startsWith('image/')));
    const existing = await Promise.all(candidates.filter(asset => asset.mimeType?.startsWith('video/')).map(async asset => await storage.headObject(asset.bucket!, asset.objectKey!).catch(() => false) ? asset : undefined));
    const byId = new Map(existing.filter((asset): asset is PreviewAssetRow => Boolean(asset)).map(asset => [asset.id, asset]));
    const coversById = new Map(candidates.filter(asset => asset.mimeType?.startsWith('image/')).map(asset => [asset.id, asset]));
    await Promise.all(rows.map(async row => {
      const asset = row.assetId ? byId.get(row.assetId) : undefined;
      if (asset?.mimeType?.startsWith('video/') && asset.workspaceId === row.workspaceId && metadataOf(row).requiresIngest !== true && asset.metadata?.requiresIngest !== true) {
        const url = '/api/v1/video-materials/' + encodeURIComponent(row.id) + '/media';
        Object.assign(row, { sourceUrl: url, previewUrl: url,
          metadata: { ...metadataOf(row), mediaValidated: metadataOf(row).mediaValidated === true || asset.metadata?.mediaValidated === true } });
      }
      const coverId = coverIdOf(row);
      const cover = coverId ? coversById.get(coverId) : undefined;
      if (cover?.mimeType?.startsWith('image/') && cover.workspaceId === row.workspaceId) {
        // A temporary storage outage must not replace a persisted poster with an expired source URL.
        Object.assign(row, { coverUrl: '/api/v1/video-materials/' + encodeURIComponent(row.id) + '/cover' });
      }
    }));
  } catch { return rows; }
  return rows;
}

const fields = `id, workspace_id AS "workspaceId", product_id AS "productId", asset_id AS "assetId", title,
  creator_name AS "creatorName", source_platform AS platform, views,
  conversion_rate::float AS "conversionRate", duration_seconds AS "durationSeconds",
  review_status AS "reviewStatus",
  NULL::numeric AS score,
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
    metadata: { type: 'object', additionalProperties: true },
  },
};

const reviewSchema = {
  type: 'object', additionalProperties: false,
  properties: { reason: { type: 'string', maxLength: 1000 } },
};

type CreateMaterial = {
  assetId: string; productId?: string; title: string; sourcePlatform?: string; creatorName?: string;
  views?: number; conversionRate?: number; durationSeconds?: number; metadata?: Record<string, unknown>;
};

export async function registerVideoMaterialRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/api/v1/video-materials/:id/media', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 256 } } } },
  }, async (request, reply) => {
    const user = await workspaceUser(request);
    const sharedVideo = await resolveSharedVideo(user.workspaceId, request.params.id);
    const result = await query<PreviewObject>(
      "SELECT a.bucket, a.object_key AS \"objectKey\", a.mime_type AS \"mimeType\", a.byte_size AS \"byteSize\" " +
      "FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id " +
      "WHERE v.workspace_id=$1 AND (v.id::text=$2 OR v.metadata->>'originalSourceId'=$2) " +
      "AND v.metadata->>'archivedAt' IS NULL AND a.status='ready' AND a.deleted_at IS NULL AND " + publicAssetDeliverySql('a') + " " +
      "AND a.byte_size>0 AND a.mime_type LIKE 'video/%' AND ($3::uuid IS NULL OR v.id=$3) " +
      "ORDER BY (v.id::text=$2) DESC, v.created_at DESC LIMIT 1",
      [sharedVideo?.workspaceId ?? user.workspaceId, request.params.id, sharedVideo?.id ?? null]);
    if (!result?.rows[0]) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
    return sendMediaPreview(request, reply, result.rows[0]);
  });
  app.get<{ Params: { id: string } }>('/api/v1/video-materials/:id/cover', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 256 } } } },
  }, async (request, reply) => {
    const user = await workspaceUser(request);
    reply.header('Cache-Control', 'private, no-store');
    const storage = getObjectStorage();
    if (!storage.isConfigured()) throw new HttpError(503, 'STORAGE_UNAVAILABLE', '素材存储尚未配置');
    const sharedVideo = await resolveSharedVideo(user.workspaceId, request.params.id);
    const readableWorkspaceId = sharedVideo?.workspaceId ?? user.workspaceId;
    const materials = await query<CoverMaterialRow>(
      `SELECT v.id, v.workspace_id AS "workspaceId", v.metadata->>'coverUrl' AS "sourceCoverUrl",
              a.bucket, a.object_key AS "objectKey", a.mime_type AS "mimeType"
         FROM video_materials v
         LEFT JOIN assets a ON a.id::text=v.metadata->>'coverAssetId' AND a.workspace_id=v.workspace_id
          AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0 AND a.byte_size<=8388608
          AND a.mime_type IN ('image/jpeg','image/png','image/webp','image/avif','image/gif')
        WHERE v.workspace_id=$1 AND (v.id::text=$2 OR v.metadata->>'originalSourceId'=$2)
          AND v.metadata->>'archivedAt' IS NULL AND ($3::uuid IS NULL OR v.id=$3)
        ORDER BY (v.id::text=$2) DESC, v.created_at DESC`, [readableWorkspaceId, request.params.id, sharedVideo?.id ?? null],
    );
    for (const cover of materials?.rows ?? []) {
      if (!cover.bucket || !cover.objectKey || !cover.mimeType) continue;
      try {
        if (!await storage.checkObject(cover.bucket, cover.objectKey)) continue;
        const bytes = await storage.readObject(cover.bucket, cover.objectKey, 8 * 1024 * 1024);
        reply.header('X-Content-Type-Options', 'nosniff');
        return reply.type(cover.mimeType).send(bytes);
      } catch (error) {
        request.log.warn({ err: error }, 'Video cover storage unavailable');
        throw new HttpError(503, 'STORAGE_UNAVAILABLE', '封面存储暂时无法访问，请稍后重试');
      }
    }
    const source = materials?.rows.find((row) => typeof row.sourceCoverUrl === 'string' && row.sourceCoverUrl.trim());
    if (source?.sourceCoverUrl) {
      try {
        const cover = await cacheRemoteVideoCover(source.workspaceId, source.id, source.sourceCoverUrl);
        reply.header('X-Content-Type-Options', 'nosniff');
        return reply.type(cover.mimeType).send(cover.bytes);
      } catch (error) {
        request.log.warn({ err: error, materialId: source.id }, 'Video source cover could not be cached');
        if (error instanceof CoverSourceError) throw new HttpError(error.statusCode, error.code, error.message);
        if (error instanceof CoverCacheWriteError) {
          reply.header('X-Content-Type-Options', 'nosniff');
          reply.header('X-Cover-Cache', 'not-persisted');
          return reply.type(error.image.mimeType).send(error.image.bytes);
        }
        throw new HttpError(503, 'COVER_UNAVAILABLE', '封面暂时无法读取，请稍后重试');
      }
    }
    throw new HttpError(404, 'MATERIAL_COVER_NOT_FOUND');
  });
  app.post<{ Body: { sourceId: string } }>('/api/v1/video-materials/preview', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['sourceId'], properties: {
      sourceId: { type: 'string', minLength: 1, maxLength: 256 },
    } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await workspaceUser(request);
    const storage = getObjectStorage();
    if (!storage.isConfigured()) throw new HttpError(503, 'STORAGE_UNAVAILABLE', '素材存储尚未配置');
    const sharedVideo = await resolveSharedVideo(user.workspaceId, request.body.sourceId);
    const readableWorkspaceId = sharedVideo?.workspaceId ?? user.workspaceId;
    const candidates = await query<{ materialId: string; bucket: string; objectKey: string }>(
      `SELECT v.id AS "materialId", a.bucket, a.object_key AS "objectKey"
         FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
        WHERE v.workspace_id=$1 AND (v.id::text=$2 OR v.metadata->>'originalSourceId'=$2)
          AND v.metadata->>'archivedAt' IS NULL AND a.status='ready' AND a.deleted_at IS NULL
          AND a.byte_size>0 AND a.mime_type LIKE 'video/%'
          AND ($3::uuid IS NULL OR v.id=$3)
        ORDER BY v.created_at DESC, (v.id::text=$2) DESC`,
      [readableWorkspaceId, request.body.sourceId, sharedVideo?.id ?? null],
    );
    for (const candidate of candidates?.rows ?? []) {
      try {
        if (!await storage.checkObject(candidate.bucket, candidate.objectKey)) continue;
        return ok(request, { materialId: candidate.materialId,
          previewUrl: '/api/v1/video-materials/' + encodeURIComponent(candidate.materialId) + '/media',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          coverUrl: '/api/v1/video-materials/' + encodeURIComponent(candidate.materialId) + '/cover' });
      } catch (error) {
        request.log.warn({ err: error }, 'Video preview storage unavailable');
        throw new HttpError(503, 'STORAGE_UNAVAILABLE', '素材已入库，但存储服务暂时无法访问，请检查存储服务及访问凭据，无需重复上传');
      }
    }
    if (candidates?.rows.length) throw new HttpError(409, 'MATERIAL_OBJECT_MISSING', '素材有上传记录，但存储中的视频文件缺失，请检查存储数据目录或恢复备份');
    return ok(request, null);
  });
  app.post<{ Body: { sourceId: string; productIds: string[]; requestKey: string } }>('/api/v1/video-materials/preview-upload', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['sourceId', 'productIds', 'requestKey'], properties: {
      sourceId: { type: 'string', minLength: 1, maxLength: 256 }, requestKey: uuidSchema,
      productIds: { type: 'array', maxItems: 2000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 256 } },
    } } },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const id = await createDownloadBatch(user.workspaceId, user.id, request.body.requestKey, [request.body.sourceId], request.body.productIds, request.requestId, 'preview-upload');
    reply.code(201);
    return ok(request, await getDownloadBatch(user.workspaceId, user.id, id));
  });
  app.post<{ Body: { sourceId: string; productIds: string[]; requestKey: string } }>('/api/v1/video-materials/preview-download', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['sourceId', 'productIds', 'requestKey'], properties: {
      sourceId: { type: 'string', minLength: 1, maxLength: 256 }, requestKey: uuidSchema,
      productIds: { type: 'array', maxItems: 2000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 256 } },
    } } },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const existing = await findPreviewDownloadBatch(user.workspaceId, user.id, request.body.sourceId, true);
    if (existing) return ok(request, existing);
    const id = await createDownloadBatch(user.workspaceId, user.id, request.body.requestKey, [request.body.sourceId], request.body.productIds, request.requestId, 'preview-download');
    reply.code(201);
    return ok(request, await getDownloadBatch(user.workspaceId, user.id, id));
  });
  app.post<{ Body: { sourceId: string } }>('/api/v1/video-materials/preview-download-progress', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['sourceId'], properties: {
      sourceId: { type: 'string', minLength: 1, maxLength: 256 },
    } } },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    return ok(request, await findPreviewDownloadBatch(user.workspaceId, user.id, request.body.sourceId));
  });
  // Bulk selections are sent in the body: 356 external IDs exceed common URL/header limits.
  app.post<{ Body: { productIds: string[] } }>('/api/v1/video-materials/selection-context', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['productIds'], properties: {
      productIds: { type: 'array', maxItems: 2000, items: { type: 'string', minLength: 1, maxLength: 256 } },
    } } },
  }, async (request) => {
    const user = await workspaceUser(request);
    const products = await loadSelectionVideoContext(user.workspaceId, request.body.productIds);
    return ok(request, { products });
  });
  app.post<{ Body: CreateMaterial }>('/api/v1/video-materials', { schema: { body: createSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const id=uploadAttemptId(request.headers['x-upload-attempt-id']);
    const attempt:UploadAttempt|undefined=id?{workspaceId:user.workspaceId,userId:user.id,operation:'material-register',id,body}:undefined;
    const outcome = await withTransaction(async (client) => {
      const commit=async()=>{
      await assertVideoAssetAvailable(client, user.workspaceId, body.assetId);
      const measured=Number((await client.query<{duration:string|null}>('SELECT duration_seconds AS duration FROM assets WHERE workspace_id=$1 AND id=$2 FOR SHARE',[user.workspaceId,body.assetId])).rows[0]?.duration);
      if (body.productId) {
        const product = await client.query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.productId]);
        if (!product.rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      }
      const result = await client.query(`INSERT INTO video_materials (workspace_id, asset_id, product_id, title, source_platform, creator_name, views, conversion_rate, duration_seconds, metadata)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING ${fields}`,
        [user.workspaceId, body.assetId, body.productId ?? null, body.title.trim(), body.sourcePlatform ?? null, body.creatorName ?? null, body.views ?? 0, body.conversionRate ?? 0, Number.isFinite(measured)&&measured>0?Math.ceil(measured):body.durationSeconds??0, JSON.stringify(body.metadata ?? {})]);
      const material = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'video_material.create', 'video_material', material.id, request.requestId);
      const resourceId = await archiveMaterial(client, { workspaceId: user.workspaceId, userId: user.id, type: 'upload', sourceId: body.assetId, restore: true }, material.id);
      return { ...material, resourceCenter: { saved: true, itemId: resourceId } };
      };
      return attempt?commitUploadAttempt(client,attempt,commit):commit();
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: ListQuery }>('/api/v1/video-materials', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties, reviewStatus: { type: 'string', enum: ['pending', 'approved', 'rejected'] }, productId: uuidSchema, productIds: { type: 'string' }, platform: { type: 'string' }, keyword: { type: 'string' }, sort: { type: 'string', enum: ['rank', 'views', 'conversion'] }, duration: { type: 'string', enum: ['15秒以内', '15-30秒', '30-60秒', '60秒以上'] }, period: { type: 'string', enum: ['全部周期', '近7天', '近30天'] }, creatorLevel: { type: 'string', enum: ['全部达人', '头部达人', '腰部达人', '素人博主'] } } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, reviewStatus, productId, productIds, platform, keyword, sort = 'rank', duration, period, creatorLevel } = request.query;
    const resolvedProductIds = resolveProductIds(productIds);
    if (resolvedProductIds.unresolved.length) {
      throw new HttpError(409, 'PRODUCT_SELECTION_MAPPING_REQUIRED', `当前选品商品尚未关联平台商品，无法查询短视频素材。请配置 PRODUCT_SELECTION_PRODUCT_ID_MAP，待关联商品：${resolvedProductIds.unresolved.join('、')}`);
    }
    const parsedProductIds = resolvedProductIds.ids;
    const now = Date.now();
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
      const pool = await client.query<ListMaterial>(`SELECT ${fields} FROM video_materials WHERE workspace_id=$1 AND metadata->>'archivedAt' IS NULL`, [user.workspaceId]);
      const sharedWorkspaceId = sharedCatalogueWorkspaceId();
      const sharing = sharedWorkspaceId && sharedWorkspaceId !== user.workspaceId && await sharedCatalogueEnabled(user.workspaceId, client);
      if (sharing) {
        // Public source IDs are selectable, but generation always uses workspace-owned references.
        const shared = await client.query<ListMaterial>(`SELECT ${fields} FROM video_materials
          WHERE workspace_id=$1 AND metadata->>'archivedAt' IS NULL
            AND metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1')
            AND product_id IN (SELECT id FROM products WHERE workspace_id=$1 AND status='active'
              AND external_platform='doubao_search' AND (metadata->>'importedFrom'='final_products.json'
                OR metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1')))`, [sharedWorkspaceId]);
        const mappings = await client.query<{ id: string; sharedProductId: string }>(
          `SELECT local.id, original.id AS "sharedProductId" FROM products local
             JOIN products original ON original.workspace_id=$2 AND original.status='active'
               AND original.external_platform=local.external_platform AND original.external_id=local.external_id
             WHERE local.workspace_id=$1 AND local.status='active'`,
          [user.workspaceId, sharedWorkspaceId],
        );
        const productIds = new Map(mappings.rows.map(row => [row.sharedProductId, row.id]));
        const references = await client.query<{ sourceId: string }>(`SELECT v.metadata->>'sharedMaterialId' AS "sourceId"
          FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
          WHERE v.workspace_id=$1 AND v.metadata->>'storageReuse'='shared_reference'
            AND v.metadata->>'archivedAt' IS NULL AND a.status='ready' AND a.deleted_at IS NULL`, [user.workspaceId]);
        const associated = new Set(references.rows.map(row => row.sourceId));
        pool.rows.push(...shared.rows.filter(row => !associated.has(row.id)).map(row => ({ ...row, productId: productIds.get(row.productId ?? '') ?? null,
          metadata: { ...row.metadata, sharedCatalogue: true } })));
      }
      // CSV periods describe the collection's statistics, independent of publication eligibility.
      const periodPool = pool.rows.flatMap(row => {
        const projected = projectCsvVideo(row, period);
        if (!projected) return [];
        if (period && row.metadata.collectionFormat !== 'buyin-csv-v1') {
          const published = new Date(String(row.metadata.publishedAt || row.createdAt)).getTime();
          if (!(published <= now && published >= now - (period === '近7天' ? 7 : 30) * 86400000)) return [];
        }
        return [projected];
      });
      const sorted = scoreVideoPool(periodPool).filter(row => {
        if (reviewStatus && row.reviewStatus !== reviewStatus) return false;
        if (productId && row.productId !== productId) return false;
        if (parsedProductIds.length && !parsedProductIds.includes(row.productId ?? '')) return false;
        if (platform && row.platform !== platform) return false;
        if (keyword && ![row.title, row.creatorName ?? ''].some(value => value.toLowerCase().includes(keyword.toLowerCase()))) return false;
        if (creatorLevel && creatorLevel !== '全部达人' && row.metadata.creatorLevel !== creatorLevel) return false;
        const seconds = row.durationSeconds;
        if (duration === '15秒以内' && !(seconds > 0 && seconds <= 15)) return false;
        if (duration === '15-30秒' && !(seconds > 15 && seconds <= 30)) return false;
        if (duration === '30-60秒' && !(seconds > 30 && seconds <= 60)) return false;
        if (duration === '60秒以上' && seconds <= 60) return false;
        return true;
      })
        .sort((a, b) => compareVideoMaterials(a, b, sort));
      const itemsWithPreview = (await attachPreviewUrls(sorted.slice((page - 1) * pageSize, page * pageSize), false))
        .map(row => row.workspaceId === user.workspaceId
          ? { ...row, ingestState: row.assetId && row.previewUrl ? (row.metadata.storageReuse === 'shared_reference' ? 'workspace_linked' : 'workspace_ready') : 'not_ready' }
          : { ...row, assetId: null, ingestState: row.previewUrl ? (row.metadata.mediaValidated === true ? 'shared_ready' : 'shared_preview') : 'not_ready',
            metadata: { ...row.metadata, downloadStatus: row.previewUrl ? 'downloaded' : 'link_only' } });
      const settings = await client.query<{ enabled: boolean }>(
        `SELECT COALESCE((values->>'legacyVideoCatalogueEnabled')::boolean, true) AS enabled
           FROM workspace_settings WHERE workspace_id=ANY($1::uuid[]) AND section='data-sources'`,
        [[user.workspaceId, ...(sharing ? [sharedWorkspaceId] : [])]],
      );
      return { ...pageResult(itemsWithPreview, sorted.length, page, pageSize),
        includeLegacyCatalogue: settings.rows.every(row => row.enabled !== false) };
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/video-materials/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query<{ id: string; assetId?: string | null }>(`SELECT ${fields} FROM video_materials WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
    return ok(request, (await attachPreviewUrls(result.rows))[0]);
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
      const rawMetadata = material.metadata && typeof material.metadata === 'object' ? material.metadata : {};
      const score = scoreVideoMaterial({ ...material, id: request.params.id }).score;
      const copyrightStatus = request.body.copyrightStatus ?? rawMetadata.copyrightStatus ?? 'unknown';
      const copyrightHint = typeof request.body.copyrightHint === 'string' ? request.body.copyrightHint.trim() : rawMetadata.copyrightHint ?? '';
      const updated = await client.query(
        'UPDATE video_materials SET updated_at=now(), metadata=metadata || jsonb_build_object(\'score\',$3::numeric,\'copyrightStatus\',$4::text) WHERE workspace_id=$1 AND id=$2 RETURNING ' + fields,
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
          if (!current.assetId) throw new HttpError(409, 'MATERIAL_ASSET_NOT_READY', '请先下载或上传视频文件，再通过审核');
          await assertVideoAssetAvailable(client, user.workspaceId, current.assetId);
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
import { publicAssetDeliverySql } from './output-delivery-policy.js';
