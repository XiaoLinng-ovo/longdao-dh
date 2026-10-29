import type { FastifyInstance } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { S3CompatibleStorage } from '../infrastructure/storage.js';
import { fail, ok } from '../types.js';
import { sendMediaPreview, type PreviewObject } from '../infrastructure/media-response.js';

type UploadBody = {
  workspaceId?: string;
  assetType?: 'image' | 'video' | 'audio' | 'document' | 'thumbnail';
  mimeType?: string;
  objectKey?: string;
};

type CreateAssetBody = {
  storageProvider?: 's3' | 'minio';
  bucket: string;
  objectKey: string;
  assetType: 'image' | 'video' | 'audio' | 'document' | 'thumbnail';
  mimeType: string;
  byteSize: number;
  checksum?: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
  sourceAssetId?: string;
};

type AssetLifecycleStatus = 'ready' | 'processing' | 'failed' | 'invalid';
type UpdateAssetStatusBody = {
  status: AssetLifecycleStatus;
};
type SaveToResourceCenterBody = {
  title?: string;
};

type AssetObjectRow = {
  id: string;
  workspace_id: string;
  bucket: string;
  object_key: string;
  status: string;
};

const storage = new S3CompatibleStorage();
const maxImageBytes = 8 * 1024 * 1024;
const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];

function imageExtension(bytes: Buffer, mimeType: string): string | undefined {
  if (mimeType === 'image/jpeg' && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (mimeType === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (mimeType === 'image/webp' && bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return undefined;
}

const createSchema = {
  type: 'object', additionalProperties: false,
  required: ['bucket', 'objectKey', 'assetType', 'mimeType', 'byteSize'],
  properties: {
    storageProvider: { type: 'string', enum: ['s3', 'minio'] },
    bucket: { type: 'string', minLength: 1, maxLength: 255 },
    objectKey: { type: 'string', minLength: 1, maxLength: 1024 },
    assetType: { type: 'string', enum: ['image', 'video', 'audio', 'document', 'thumbnail'] },
    mimeType: { type: 'string', minLength: 1, maxLength: 255 },
    byteSize: { type: 'integer', minimum: 0 },
    checksum: { type: 'string', maxLength: 128 },
    width: { type: 'integer', minimum: 1 },
    height: { type: 'integer', minimum: 1 },
    durationSeconds: { type: 'number', minimum: 0 },
    sourceAssetId: uuidSchema,
  },
};

const statusSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['status'],
  properties: {
    status: { type: 'string', enum: ['ready', 'processing', 'failed', 'invalid'] },
  },
};

const saveToResourceCenterSchema = {
  type: 'object', additionalProperties: false,
  properties: { title: { type: 'string', maxLength: 200 } },
};

const assetFields = `id, workspace_id AS "workspaceId", storage_provider AS "storageProvider", bucket, object_key AS "objectKey",
  asset_type AS "assetType", mime_type AS "mimeType", byte_size AS "byteSize", checksum, width, height,
  duration_seconds AS "durationSeconds", status, source_asset_id AS "sourceAssetId", metadata,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

/**
 * The task requests `processing`, `failed`, and `invalid` lifecycle statuses.
 * The existing assets.status CHECK constraint only allows
 * pending/ready/scanning/transcoding/rejected/deleted, so we persist these
 * requested statuses to the closest schema-safe value rather than altering DB.
 */
const persistedStatus: Record<AssetLifecycleStatus, string> = {
  ready: 'ready',
  processing: 'scanning',
  failed: 'rejected',
  invalid: 'rejected',
};

async function lockActiveAsset(client: import('pg').PoolClient, workspaceId: string, assetId: string) {
  const found = await client.query<AssetObjectRow>(
    `SELECT id, workspace_id, bucket, object_key, status
       FROM assets
      WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL
      FOR UPDATE`,
    [assetId, workspaceId],
  );

  if (!found.rows[0]) throw new HttpError(404, 'ASSET_NOT_FOUND');
  return found.rows[0];
}

async function registerUploadedAsset(workspaceId: string, userId: string, body: CreateAssetBody, requestId: string) {
  return withTransaction(async (client) => {
    const result = await client.query(`INSERT INTO assets (workspace_id, storage_provider, bucket, object_key, asset_type, mime_type, byte_size, checksum, width, height, duration_seconds, status, source_asset_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ready',$12) RETURNING ${assetFields}`,
      [workspaceId, body.storageProvider ?? 's3', body.bucket, body.objectKey, body.assetType, body.mimeType, body.byteSize, body.checksum ?? null, body.width ?? null, body.height ?? null, body.durationSeconds ?? null, body.sourceAssetId ?? null]);
    const asset = result.rows[0];
    await audit(client, workspaceId, userId, 'asset.create', 'asset', asset.id, requestId);
    return asset;
  });
}

export async function registerAssetRoutes(app: FastifyInstance) {
  app.addContentTypeParser(imageTypes, { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  app.post<{ Body: Buffer }>('/api/v1/assets/images', {
    bodyLimit: maxImageBytes,
    preParsing: async (request, _reply, payload) => {
      await workspaceUser(request, writerRoles);
      return payload;
    },
    errorHandler: (error, request, reply) => {
      if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return fail(request, reply, 413, 'IMAGE_TOO_LARGE', '商品图片不能超过 8MB');
      if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return fail(request, reply, 415, 'INVALID_IMAGE_TYPE', '请上传 PNG、JPEG 或 WebP 商品图片');
      throw error;
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const mimeType = request.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? '';
    const bytes = request.body;
    if (!imageTypes.includes(mimeType) || !Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'INVALID_IMAGE', '请上传非空的 PNG、JPEG 或 WebP 商品图片');
    const extension = imageExtension(bytes, mimeType);
    if (!extension) throw new HttpError(400, 'INVALID_IMAGE', '图片内容与格式不符，请重新导出为 PNG、JPEG 或 WebP 后上传');
    const objectKey = `${user.workspaceId}/product-reference/${randomUUID()}.${extension}`;
    const context = { requestId: request.requestId, workspaceId: user.workspaceId, mimeType, byteSize: bytes.length };
    request.log.info(context, 'Product image upload started');
    try {
      await storage.putObject({ objectKey, body: bytes, mimeType });
    } catch (error) {
      request.log.error({ ...context, err: error }, 'Product image storage upload failed');
      throw new HttpError(503, 'STORAGE_UNAVAILABLE', '图片存储服务暂时不可用，请稍后重试');
    }
    let asset;
    try {
      asset = await registerUploadedAsset(user.workspaceId, user.id, {
        storageProvider: storage.storageProvider, bucket: storage.defaultBucket, objectKey,
        assetType: 'image', mimeType, byteSize: bytes.length, checksum: createHash('sha256').update(bytes).digest('hex'),
      }, request.requestId);
    } catch (error) {
      const removed = await storage.deleteObject(storage.defaultBucket, objectKey);
      request.log.error({ ...context, err: error, removed }, 'Product image registration failed');
      throw new HttpError(500, 'ASSET_REGISTRATION_FAILED', '图片资料保存失败，请稍后重试');
    }
    request.log.info({ ...context, assetId: asset.id }, 'Product image upload completed');
    return reply.code(201).send(ok(request, asset));
  });

  app.post<{ Body: UploadBody }>('/api/v1/assets/upload-url', async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body ?? {};
    if (!body.assetType || !body.mimeType || !body.objectKey) {
      reply.code(400);
      return { data: null, error: { code: 'INVALID_ASSET_REQUEST', message: 'assetType, mimeType and objectKey are required' }, requestId: request.requestId };
    }
    try {
      const signed = await storage.createUploadUrl({ workspaceId: user.workspaceId, assetType: body.assetType, mimeType: body.mimeType, objectKey: `${user.workspaceId}/${body.objectKey.replace(/^\/+/, '')}` });
      return ok(request, signed);
    } catch (error) {
      request.log.error(error);
      reply.code(503);
      return { data: null, error: { code: 'STORAGE_UNAVAILABLE', message: 'Object storage is not configured' }, requestId: request.requestId };
    }
  });

  app.post<{ Body: CreateAssetBody }>('/api/v1/assets', { schema: { body: createSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    if (body.bucket !== storage.defaultBucket || !body.objectKey.startsWith(`${user.workspaceId}/`)) throw new HttpError(400, 'INVALID_ASSET_LOCATION', '素材必须使用当前工作空间的上传地址');
    if (!await storage.headObject(body.bucket, body.objectKey)) throw new HttpError(409, 'ASSET_OBJECT_NOT_READY', '文件未上传成功，不能登记为可用素材');
    const outcome = await registerUploadedAsset(user.workspaceId, user.id, body, request.requestId);
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: { page: number; pageSize: number } }>('/api/v1/assets', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20 } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query('SELECT count(*) FROM assets WHERE workspace_id=$1 AND deleted_at IS NULL', [user.workspaceId]);
      const rows = await client.query(`SELECT ${assetFields} FROM assets WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [user.workspaceId, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/assets/:id/content', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request);
    const result = await query<PreviewObject>(
      `SELECT bucket, object_key AS "objectKey", mime_type AS "mimeType", byte_size AS "byteSize"
        FROM assets WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL AND byte_size>0`,
      [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'ASSET_NOT_FOUND');
    return sendMediaPreview(request, reply, result.rows[0]);
  });

  app.get<{ Params: { id: string } }>('/api/v1/assets/:id/download-url', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request);
    const result = await query<{ id: string; workspace_id: string; bucket: string; object_key: string }>(
      `SELECT id, workspace_id, bucket, object_key FROM assets WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL`,
      [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'ASSET_NOT_FOUND');
    try {
      if (!await storage.headObject(result.rows[0].bucket, result.rows[0].object_key)) throw new HttpError(404, 'ASSET_OBJECT_NOT_FOUND', '素材文件已不存在，请重新上传');
      const signed = await storage.createDownloadUrl(result.rows[0].bucket, result.rows[0].object_key);
      return ok(request, signed);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      reply.code(503);
      return { data: null, error: { code: 'STORAGE_UNAVAILABLE', message: 'Object storage is not configured' }, requestId: request.requestId };
    }
  });

  app.patch<{ Params: { id: string }; Body: UpdateAssetStatusBody }>('/api/v1/assets/:id/status', {
    schema: { params: idParams, body: statusSchema },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const requestedStatus = request.body.status;
    const asset = await withTransaction(async (client) => {
      const current = await lockActiveAsset(client, user.workspaceId, request.params.id);
      if (requestedStatus === 'ready' && !await storage.headObject(current.bucket, current.object_key)) throw new HttpError(409, 'ASSET_OBJECT_NOT_READY', '文件不存在，不能标记为可用素材');
      const updated = await client.query(
        `UPDATE assets
            SET status=$3, updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${assetFields}`,
        [request.params.id, user.workspaceId, persistedStatus[requestedStatus]],
      );
      await audit(client, user.workspaceId, user.id, 'asset.status.update', 'asset', request.params.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, asset);
  });

  app.post<{ Params: { id: string }; Body: SaveToResourceCenterBody }>('/api/v1/assets/:id/resource-center', {
    schema: { params: idParams, body: saveToResourceCenterSchema },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const asset = await withTransaction(async (client) => {
      await lockActiveAsset(client, user.workspaceId, request.params.id);
      const title = request.body?.title?.trim() ?? '';
      const updated = await client.query(
        `UPDATE assets
            SET metadata=jsonb_set(
              jsonb_set(COALESCE(metadata, '{}'::jsonb), '{resourceCenterSaved}', 'true'::jsonb, true),
              '{resourceCenterTitle}', COALESCE(to_jsonb(NULLIF($3, '')), 'null'::jsonb), true
            ), updated_at=now()
          WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL
          RETURNING ${assetFields}`,
        [request.params.id, user.workspaceId, title],
      );
      await audit(client, user.workspaceId, user.id, 'asset.resource-center.save', 'asset', request.params.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, asset);
  });

  app.delete<{ Params: { id: string } }>('/api/v1/assets/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const asset = await withTransaction(async (client) => {
      const current = await lockActiveAsset(client, user.workspaceId, request.params.id);
      const updated = await client.query(
        `UPDATE assets
            SET deleted_at=now(), updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${assetFields}`,
        [current.id, user.workspaceId],
      );
      await storage.deleteObject(current.bucket, current.object_key);
      await audit(client, user.workspaceId, user.id, 'asset.delete', 'asset', current.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, asset);
  });

  app.post<{ Params: { id: string } }>('/api/v1/assets/:id/invalidate', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const asset = await withTransaction(async (client) => {
      await lockActiveAsset(client, user.workspaceId, request.params.id);
      const updated = await client.query(
        `UPDATE assets
            SET status=$3, updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${assetFields}`,
        [request.params.id, user.workspaceId, persistedStatus.invalid],
      );
      await audit(client, user.workspaceId, user.id, 'asset.invalidate', 'asset', request.params.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, asset);
  });
}
