import { creationAssetAccess } from './creation-privacy.js';
import type { FastifyInstance } from 'fastify';
import { assertAssetNotGenerating } from './generation-input-snapshot.js';
import { archiveAsset } from './resource-center-service.js';
import {recordVideoFingerprint,joinPersonalVideoGroup} from './resource-video-identity.js';
import {MAX_VIDEO_BYTES,MAX_VIDEO_MINUTES,inspectVideoFile} from '../infrastructure/video-ingest.js';
import {VideoToolError} from '../infrastructure/video-validator-environment.js';
import { saveImageUpload } from './image-upload.js';
import { commitUploadAttempt,replayUploadAttempt,uploadAttemptId,type UploadAttempt } from './resource-upload-attempt.js';
import { joinPersonalImageGroup } from './image-identity.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { S3CompatibleStorage } from '../infrastructure/storage.js';
import { storageOperationError } from '../infrastructure/storage-errors.js';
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

async function registerUploadedAsset(workspaceId: string, userId: string, body: CreateAssetBody, requestId: string,attempt?:UploadAttempt,videoBytes?:Buffer) {
  return withTransaction(async (client) => {
    const commit=async()=>{
    const result = await client.query(`INSERT INTO assets (workspace_id, storage_provider, bucket, object_key, asset_type, mime_type, byte_size, checksum, width, height, duration_seconds, status, source_asset_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ready',$12) RETURNING ${assetFields}`,
      [workspaceId, body.storageProvider ?? 's3', body.bucket, body.objectKey, body.assetType, body.mimeType, body.byteSize, body.checksum ?? null, body.width ?? null, body.height ?? null, body.durationSeconds ?? null, body.sourceAssetId ?? null]);
    const asset = result.rows[0];
    if(videoBytes)await recordVideoFingerprint(client,workspaceId,asset.id,videoBytes);
    await audit(client, workspaceId, userId, 'asset.create', 'asset', asset.id, requestId);
    const resourceId = await archiveAsset(client, { workspaceId, userId, type: 'upload', sourceId: asset.id, restore: true }, asset.id);
    const displayId=resourceId&&videoBytes?await joinPersonalVideoGroup(client,workspaceId,userId,resourceId,true):resourceId;
    return { ...asset, resourceCenter: { saved: Boolean(displayId), itemId: displayId ?? null } };
    };
    return attempt?commitUploadAttempt(client,attempt,commit):commit();
  });
}

export async function registerAssetRoutes(app: FastifyInstance) {
  app.addHook('preHandler',async request=>{
    const match=/^\/api\/v1\/assets\/([a-f0-9-]{36})(?:\/|$)/i.exec(request.url.split('?')[0]);
    if(match&&(await query("SELECT 1 FROM assets WHERE id=$1 AND (metadata->>'kind'='appeal-private' OR NOT ("+publicAssetDeliverySql('assets')+"))",[match[1]]))?.rowCount)throw new HttpError(404,'ASSET_NOT_FOUND');
  });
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
    const attemptId=request.headers['x-upload-attempt-id'];
    if(attemptId!==undefined&&(typeof attemptId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId)))
      throw new HttpError(400,'INVALID_UPLOAD_ATTEMPT');
    let title='';
    try{title=decodeURIComponent(String(request.headers['x-resource-title']??'')).trim();}
    catch{throw new HttpError(400,'INVALID_RESOURCE_TITLE');}
    if(title.length>200)throw new HttpError(400,'INVALID_RESOURCE_TITLE');
    const asset=await saveImageUpload({workspaceId:user.workspaceId,userId:user.id,bytes,mimeType,extension,
      attemptId,title,requestId:request.requestId},storage,assetFields);
    return reply.code(201).send(ok(request,asset));
  });

  app.post<{ Body: UploadBody }>('/api/v1/assets/upload-url', async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body ?? {};
    if (!body.assetType || !body.mimeType || !body.objectKey) {
      reply.code(400);
      return { data: null, error: { code: 'INVALID_ASSET_REQUEST', message: '请填写素材类型、文件格式和上传路径' }, requestId: request.requestId };
    }
    try {
      const objectKey = user.workspaceId + '/' + body.objectKey.replace(/^\/+/, '');
      const existing = await query('SELECT 1 FROM storage_objects WHERE storage_provider=$1 AND bucket=$2 AND object_key=$3', [storage.storageProvider, storage.defaultBucket, objectKey]);
      if (existing?.rowCount) throw new HttpError(409, 'ASSET_OBJECT_IMMUTABLE', '已保存的文件不能覆盖，请使用新的上传路径');
      const signed = await storage.createUploadUrl({ workspaceId: user.workspaceId, assetType: body.assetType, mimeType: body.mimeType, objectKey: `${user.workspaceId}/${body.objectKey.replace(/^\/+/, '')}` });
      return ok(request, signed);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      request.log.error({ err: error }, 'Asset upload URL creation failed');
      reply.code(503);
      throw storageOperationError(error);
    }
  });

  app.post<{ Body: CreateAssetBody }>('/api/v1/assets', { schema: { body: createSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    if (body.bucket !== storage.defaultBucket || !body.objectKey.startsWith(`${user.workspaceId}/`)) throw new HttpError(400, 'INVALID_ASSET_LOCATION', '素材必须使用当前工作空间的上传地址');
    const id=uploadAttemptId(request.headers['x-upload-attempt-id']);
    const attempt:UploadAttempt|undefined=id?{workspaceId:user.workspaceId,userId:user.id,operation:'asset-register',id,body}:undefined;
    if(attempt){
      const replay=await replayUploadAttempt(attempt);
      if(replay)return reply.code(201).send(ok(request,replay));
      const head=await storage.inspectObject(body.bucket,body.objectKey).catch((error:unknown)=>{throw storageOperationError(error);});
      if(!head||head.byteSize!==body.byteSize||head.byteSize<=0)throw new HttpError(409,'ASSET_OBJECT_NOT_READY','文件未完整上传，不能登记为可用素材');
    }
    else if (!await storage.checkObject(body.bucket, body.objectKey).catch((error: unknown) => { throw storageOperationError(error); })) throw new HttpError(409, 'ASSET_OBJECT_NOT_READY', '文件未上传成功，不能登记为可用素材');
    let videoBytes:Buffer|undefined;
    let verifiedBody=body;
    if(body.assetType==='video'){
      if(body.byteSize>MAX_VIDEO_BYTES)throw new HttpError(413,'VIDEO_TOO_LARGE','视频不能超过 250MB');
      videoBytes=await storage.readObject(body.bucket,body.objectKey,MAX_VIDEO_BYTES).catch((error:unknown)=>{throw storageOperationError(error);});
      if(!videoBytes.length||videoBytes.length!==body.byteSize)throw new HttpError(409,'ASSET_OBJECT_NOT_READY','视频未完整上传');
      try{
        // Uploaded objects are immutable: inspect exact bytes, never transcode behind the saved key.
        const media=await inspectVideoFile(videoBytes,{requireCompatible:true});
        verifiedBody={...body,durationSeconds:media.durationSeconds,width:media.width,height:media.height,checksum:media.checksum};
      }catch(error){
        if(error instanceof VideoToolError)throw new HttpError(503,error.code,'视频校验工具暂不可用，请稍后重试登记');
        throw new HttpError(400,'VIDEO_MEDIA_INVALID',`视频不能完整解码、超过${MAX_VIDEO_MINUTES}分钟或4096分辨率，或不是兼容MP4/H.264/AAC；请检查后重新上传`);
      }
    }
    const outcome = await registerUploadedAsset(user.workspaceId, user.id, verifiedBody, request.requestId,attempt,videoBytes);
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: { page: number; pageSize: number } }>('/api/v1/assets', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20 } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query("SELECT count(*) FROM assets WHERE workspace_id=$1 AND deleted_at IS NULL AND COALESCE(metadata->>'kind','')<>'appeal-private'" + ' AND ' + publicAssetDeliverySql('assets') + ' AND ' + creationAssetAccess('assets', '$2', false), [user.workspaceId, user.id]);
      const rows = await client.query(`SELECT ${assetFields} FROM assets WHERE workspace_id=$1 AND deleted_at IS NULL AND COALESCE(metadata->>'kind','')<>'appeal-private' AND ${publicAssetDeliverySql('assets')} AND ${creationAssetAccess('assets', '$2', false)} ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`, [user.workspaceId, user.id, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/assets/:id/content', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request);
    const result = await query<PreviewObject>(
      `SELECT bucket, object_key AS "objectKey", mime_type AS "mimeType", byte_size AS "byteSize"
        FROM assets WHERE ${publicAssetDeliverySql('assets')} AND id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL AND byte_size>0`,
      [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'ASSET_NOT_FOUND');
    return sendMediaPreview(request, reply, result.rows[0]);
  });

  app.get<{ Params: { id: string } }>('/api/v1/assets/:id/download-url', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request);
    const result = await query<{ id: string; workspace_id: string; bucket: string; object_key: string }>(
      `SELECT id, workspace_id, bucket, object_key FROM assets WHERE ${publicAssetDeliverySql('assets')} AND id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL`,
      [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'ASSET_NOT_FOUND');
    try {
      if (!await storage.checkObject(result.rows[0].bucket, result.rows[0].object_key)) throw new HttpError(404, 'ASSET_OBJECT_NOT_FOUND', '素材文件已不存在，请重新上传');
      const signed = await storage.createDownloadUrl(result.rows[0].bucket, result.rows[0].object_key);
      return ok(request, signed);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      reply.code(503);
      throw storageOperationError(error);
    }
  });

  app.patch<{ Params: { id: string }; Body: UpdateAssetStatusBody }>('/api/v1/assets/:id/status', {
    schema: { params: idParams, body: statusSchema },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const requestedStatus = request.body.status;
    const asset = await withTransaction(async (client) => {
      const current = await lockActiveAsset(client, user.workspaceId, request.params.id);
      if (requestedStatus !== 'ready') await assertAssetNotGenerating(client, user.workspaceId, current.id);
      if (requestedStatus === 'ready' && !await storage.checkObject(current.bucket, current.object_key).catch((error: unknown) => { throw storageOperationError(error); })) throw new HttpError(409, 'ASSET_OBJECT_NOT_READY', '文件不存在，不能标记为可用素材');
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
      const resourceId = await archiveAsset(client, { workspaceId: user.workspaceId, userId: user.id, type: 'manual', sourceId: request.params.id, restore: true }, request.params.id, title);
      const itemId=resourceId ? updated.rows[0].assetType==='video'
        ? await joinPersonalVideoGroup(client,user.workspaceId,user.id,resourceId,true)
        : await joinPersonalImageGroup(client,user.workspaceId,user.id,resourceId,true) : null;
      return { ...updated.rows[0], resourceCenter: { saved: Boolean(itemId), itemId } };
    });
    return ok(request, asset);
  });

  app.delete<{ Params: { id: string } }>('/api/v1/assets/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const asset = await withTransaction(async (client) => {
      const current = await lockActiveAsset(client, user.workspaceId, request.params.id);
      await assertAssetNotGenerating(client, user.workspaceId, current.id);
      const updated = await client.query(
        `UPDATE assets
            SET deleted_at=now(), updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${assetFields}`,
        [current.id, user.workspaceId],
      );
      // Physical reclamation is deferred until all workspace/task references and retention are checked.
      await audit(client, user.workspaceId, user.id, 'asset.delete', 'asset', current.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, asset);
  });

  app.post<{ Params: { id: string } }>('/api/v1/assets/:id/invalidate', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const asset = await withTransaction(async (client) => {
      await lockActiveAsset(client, user.workspaceId, request.params.id);
      await assertAssetNotGenerating(client, user.workspaceId, request.params.id);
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
import { publicAssetDeliverySql } from './output-delivery-policy.js';
