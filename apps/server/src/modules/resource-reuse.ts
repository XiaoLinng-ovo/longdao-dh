import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import sharp from 'sharp';
import { audit, HttpError, uuidSchema, workspaceUser, writerRoles } from '../infrastructure/http.js';
import { withTransaction } from '../infrastructure/postgres.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { inspectVideoFile, MAX_VIDEO_BYTES } from '../infrastructure/video-ingest.js';
import { ok } from '../types.js';
import { resourceProjection } from './resource-center.js';
import { sharedCatalogueWorkspaceId } from './product-selection/shared-catalogue.js';
import { storageOperationError } from '../infrastructure/storage-errors.js';

export type ResourcePurpose = 'reference-image' | 'brand-image' | 'reference-video' | 'original-video';
type ResourceRow = { id: string; title: string; category: string; assetId: string | null; status: string };
export type ReusedResource = { resourceId: string; assetId: string; materialId?: string; title: string };

/** Resolve personal visibility first. A workspace asset ID alone never grants reuse permission. */
export async function resolveResourceAsset(client: PoolClient, workspaceId: string, userId: string, resourceId: string, purpose: ResourcePurpose) {
  const result = await client.query<ResourceRow>(resourceProjection + ' SELECT * FROM visible WHERE id=$4 AND "hiddenAt" IS NULL',
    [workspaceId, userId, sharedCatalogueWorkspaceId() ?? null, resourceId]);
  const resource = result.rows[0];
  if (!resource) throw new HttpError(404, 'RESOURCE_NOT_FOUND', '资源不存在或不在你的资源中心中');
  const image = purpose === 'reference-image' || purpose === 'brand-image';
  if (resource.status !== 'ready' || !resource.assetId) throw new HttpError(409, 'RESOURCE_NOT_READY', '资源尚未在当前空间完成入库，请先完成入库');
  if ((resource.category === 'image') !== image) throw new HttpError(422, 'RESOURCE_TYPE_INVALID', '资源类型不符合当前用途');
  const asset = (await client.query<{ id: string; bucket: string; objectKey: string; mimeType: string; byteSize: string; assetType: string; sourceAssetId: string | null; kind: string | null }>(
    `SELECT id,bucket,object_key AS "objectKey",mime_type AS "mimeType",byte_size AS "byteSize",asset_type AS "assetType",
       source_asset_id AS "sourceAssetId",metadata->>'kind' AS kind FROM assets
     WHERE workspace_id=$1 AND id=$2 AND status='ready' AND deleted_at IS NULL
       AND COALESCE(metadata->>'requiresIngest','false')<>'true' FOR SHARE`, [workspaceId, resource.assetId])).rows[0];
  const limit = image ? 8 * 1024 * 1024 : MAX_VIDEO_BYTES;
  if (!asset || !asset.bucket || !asset.objectKey || Number(asset.byteSize) <= 0 || Number(asset.byteSize) > limit
    || asset.assetType !== (image ? 'image' : 'video')
    || (image ? !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mimeType) || Boolean(asset.sourceAssetId) || ['analysis-frame','appeal-private'].includes(asset.kind??'') : asset.mimeType !== 'video/mp4')) {
    throw new HttpError(422, 'RESOURCE_FILE_INVALID', image ? '请选择 8MB 以内的 PNG、JPEG 或 WebP 原始图片' : '请选择 250MB 以内的 MP4 视频');
  }
  const storage = getObjectStorage();
  let bytes: Buffer;
  try {
    if (!await storage.checkObject(asset.bucket, asset.objectKey)) throw new HttpError(409, 'RESOURCE_OBJECT_MISSING', '资源文件已不存在，请重新上传');
    bytes = await storage.readObject(asset.bucket, asset.objectKey, limit);
  } catch (cause) { if (cause instanceof HttpError) throw cause; throw storageOperationError(cause); }
  if (bytes.length !== Number(asset.byteSize)) throw new HttpError(422, 'RESOURCE_FILE_INVALID', '资源文件大小不匹配，请重新入库');
  let media: Awaited<ReturnType<typeof inspectVideoFile>> | undefined;
  try {
    if (image) {
      const decoded = sharp(bytes, { limitInputPixels: 4096 * 4096, animated: false });
      const metadata = await decoded.metadata();
      if (!metadata.width || !metadata.height || metadata.width > 4096 || metadata.height > 4096 || metadata.pages && metadata.pages > 1
        || ({ png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' } as Record<string, string>)[metadata.format ?? ''] !== asset.mimeType) throw new Error('图片格式或尺寸不符合要求');
      await decoded.stats();
    } else media = await inspectVideoFile(bytes, { requireCompatible: true });
  } catch (cause) { throw new HttpError(422, 'RESOURCE_MEDIA_INVALID', cause instanceof Error ? cause.message : '资源文件无法解码'); }
  return { resource, asset, media };
}

export async function registerResourceReuseRoutes(app: FastifyInstance) {
  app.post<{ Body: { resourceIds: string[]; purpose: Exclude<ResourcePurpose, 'original-video'>; recreationSessionId?: string; rightsConfirmed?: boolean } }>(
    '/api/v1/resource-center/resolve', { schema: { body: { type: 'object', additionalProperties: false, required: ['resourceIds', 'purpose'], properties: {
      resourceIds: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: uuidSchema },
      purpose: { type: 'string', enum: ['reference-image', 'brand-image', 'reference-video'] }, recreationSessionId: uuidSchema, rightsConfirmed: { type: 'boolean' },
    } } } }, async request => {
      const user = await workspaceUser(request, writerRoles), body = request.body;
      if (body.resourceIds.length > (body.purpose === 'brand-image' ? 1 : body.purpose === 'reference-image' ? 4 : 20)) throw new HttpError(400, 'RESOURCE_SELECTION_LIMIT');
      if (body.purpose !== 'reference-image' && !body.rightsConfirmed) throw new HttpError(400, 'RESOURCE_RIGHTS_REQUIRED', '请确认拥有所选资源的使用权');
      if (body.purpose === 'reference-video' && !body.recreationSessionId) throw new HttpError(400, 'RECREATION_SESSION_REQUIRED');
      if (body.purpose !== 'reference-video' && body.recreationSessionId) throw new HttpError(400, 'RESOURCE_CONTEXT_INVALID');
      return ok(request, await withTransaction(async client => {
        if (body.recreationSessionId) {
          const session = await client.query('SELECT id FROM recreation_sessions WHERE workspace_id=$1 AND id=$2 AND created_by=$3 FOR SHARE', [user.workspaceId, body.recreationSessionId, user.id]);
          if (!session.rowCount) throw new HttpError(404, 'RECREATION_SESSION_NOT_FOUND');
        }
        const items: ReusedResource[] = [], seen = new Set<string>();
        // Stable lock order prevents overlapping multi-selection requests from deadlocking.
        for (const id of [...body.resourceIds].sort()) {
          const { resource, asset, media } = await resolveResourceAsset(client, user.workspaceId, user.id, id, body.purpose);
          if (seen.has(asset.id)) continue;
          seen.add(asset.id);
          let materialId: string | undefined;
          if (media) {
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`resource-reference:${user.workspaceId}:${body.recreationSessionId}:${asset.id}`]);
            materialId = (await client.query<{ id: string }>(`SELECT id FROM video_materials WHERE workspace_id=$1 AND asset_id=$2
              AND metadata->>'recreationSessionId'=$3 AND metadata->>'archivedAt' IS NULL ORDER BY created_at,id LIMIT 1`, [user.workspaceId, asset.id, body.recreationSessionId])).rows[0]?.id;
            if (!materialId) materialId = (await client.query<{ id: string }>(`INSERT INTO video_materials(workspace_id,asset_id,title,source_platform,duration_seconds,metadata)
              VALUES($1,$2,$3,'资源中心',$4,$5::jsonb) RETURNING id`, [user.workspaceId, asset.id, resource.title, Math.round(media.durationSeconds), JSON.stringify({
              recreationSessionId: body.recreationSessionId, referenceVideo: true, usageRightsConfirmed: true, mediaValidated: true, downloadStatus: 'downloaded',
              resourceId: resource.id, reusedBy: user.id, checksum: media.checksum,
            })])).rows[0].id;
          }
          items.push({ resourceId: id, assetId: asset.id, title: resource.title, ...(materialId ? { materialId } : {}) });
          await audit(client, user.workspaceId, user.id, 'resource.reuse', 'resource_item', id, request.requestId);
        }
        return { items: body.resourceIds.flatMap(id => items.filter(item => item.resourceId === id)) };
      }));
    });
}
