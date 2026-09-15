import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { S3CompatibleStorage } from '../infrastructure/storage.js';
import { ok } from '../types.js';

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

type AssetObjectRow = {
  id: string;
  workspace_id: string;
  bucket: string;
  object_key: string;
  status: string;
};

const storage = new S3CompatibleStorage();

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

export async function registerAssetRoutes(app: FastifyInstance) {
  app.post<{ Body: UploadBody }>('/api/v1/assets/upload-url', async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body ?? {};
    if (!body.assetType || !body.mimeType || !body.objectKey) {
      reply.code(400);
      return { data: null, error: { code: 'INVALID_ASSET_REQUEST', message: 'assetType, mimeType and objectKey are required' }, requestId: request.requestId };
    }
    try {
      const signed = await storage.createUploadUrl({ workspaceId: user.workspaceId, assetType: body.assetType, mimeType: body.mimeType, objectKey: body.objectKey });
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
    const outcome = await withTransaction(async (client) => {
      const result = await client.query(`INSERT INTO assets (workspace_id, storage_provider, bucket, object_key, asset_type, mime_type, byte_size, checksum, width, height, duration_seconds, status, source_asset_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ready',$12) RETURNING ${assetFields}`,
        [user.workspaceId, body.storageProvider ?? 's3', body.bucket, body.objectKey, body.assetType, body.mimeType, body.byteSize, body.checksum ?? null, body.width ?? null, body.height ?? null, body.durationSeconds ?? null, body.sourceAssetId ?? null]);
      const asset = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'asset.create', 'asset', asset.id, request.requestId);
      return asset;
    });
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

  app.get<{ Params: { id: string } }>('/api/v1/assets/:id/download-url', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request);
    const result = await query<{ id: string; workspace_id: string; bucket: string; object_key: string }>(
      `SELECT id, workspace_id, bucket, object_key FROM assets WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL`,
      [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'ASSET_NOT_FOUND');
    try {
      const signed = await storage.createDownloadUrl(result.rows[0].bucket, result.rows[0].object_key);
      return ok(request, signed);
    } catch {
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
      await lockActiveAsset(client, user.workspaceId, request.params.id);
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
