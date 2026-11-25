import type { PoolClient } from 'pg';
import { HttpError } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { storageOperationError } from '../infrastructure/storage-errors.js';
import { resolveSharedVideo } from './product-selection/shared-catalogue.js';
import { syncMaterialResource } from './resource-center-service.js';

type ReferenceSource = { id: string; sharedWorkspaceId?: string; sharedMaterialId?: string; assetId?: string };

/** Only the public catalogue can grant a workspace-owned reference. No bytes are copied. */
export async function associateSharedVideo(client: PoolClient, workspaceId: string, productId: string, source: ReferenceSource) {
  const sourceId = source.sharedMaterialId ?? source.id;
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['shared-video:' + workspaceId + ':' + sourceId]);
  const shared = await resolveSharedVideo(workspaceId, sourceId, client);
  if (!shared || shared.workspaceId !== source.sharedWorkspaceId || shared.workspaceId === workspaceId) {
    throw new HttpError(409, 'SHARED_VIDEO_UNAVAILABLE', '公共素材已下架或停止共享，请重新选择素材');
  }
  const found = await client.query<{
    id: string; assetId: string; metadata: Record<string, unknown>; bucket: string; objectKey: string;
  }>(
    `SELECT v.id,a.id AS "assetId",v.metadata,a.bucket,a.object_key AS "objectKey"
       FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
       JOIN products original ON original.id=v.product_id AND original.workspace_id=v.workspace_id
       JOIN products local ON local.workspace_id=$1 AND local.id=$4 AND local.status='active'
         AND local.external_platform=original.external_platform AND local.external_id=original.external_id
       WHERE v.workspace_id=$2 AND v.id=$3 AND a.id=$5 AND a.status='ready' AND a.deleted_at IS NULL
         AND a.byte_size>0 AND a.mime_type LIKE 'video/%'
         AND COALESCE(a.metadata->>'requiresIngest','false')<>'true'
         AND COALESCE(v.metadata->>'requiresIngest','false')<>'true'
         AND (a.metadata->>'mediaValidated'='true' OR v.metadata->>'mediaValidated'='true')
       FOR SHARE OF v,a,original,local`,
    [workspaceId, shared.workspaceId, shared.id, productId, source.assetId],
  );
  const original = found.rows[0];
  if (!original) throw new HttpError(409, 'SHARED_VIDEO_NOT_READY', '公共视频尚未完成入库校验或商品关联已变化，请刷新后重试');
  if (!await getObjectStorage().checkObject(original.bucket, original.objectKey).catch(error => { throw storageOperationError(error); })) {
    throw new HttpError(409, 'SHARED_VIDEO_OBJECT_MISSING', '公共视频文件已不存在，请重新下载或补传原视频');
  }
  const existing = await client.query<{ id: string; assetId: string }>(
    `SELECT v.id,a.id AS "assetId" FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
      WHERE v.workspace_id=$1 AND v.product_id=$2 AND v.metadata->>'sharedMaterialId'=$3
        AND v.metadata->>'storageReuse'='shared_reference' AND v.metadata->>'archivedAt' IS NULL
        AND a.status='ready' AND a.deleted_at IS NULL FOR SHARE OF v,a`, [workspaceId, productId, shared.id],
  );
  if (existing.rows[0]) {
    await syncMaterialResource(client,workspaceId,shared.id,existing.rows[0].assetId);
    return existing.rows[0].id;
  }
  await client.query(`UPDATE video_materials SET metadata=metadata || jsonb_build_object('archivedAt',now()),updated_at=now()
    WHERE workspace_id=$1 AND metadata->>'sharedMaterialId'=$2 AND metadata->>'storageReuse'='shared_reference'
      AND metadata->>'archivedAt' IS NULL`, [workspaceId, shared.id]);
  const copyAsset = async (assetId: string, parentId?: string) => {
    const asset = await client.query<{ id: string }>(
      `INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,width,height,duration_seconds,status,source_asset_id,metadata)
       SELECT $1,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,width,height,duration_seconds,'ready',$3,
         jsonb_build_object('storageReuse','shared_reference','mediaValidated',true,'requiresIngest',false)
       FROM assets WHERE workspace_id=$2 AND id=$4 AND status='ready' AND deleted_at IS NULL
       ON CONFLICT(workspace_id,storage_object_id) WHERE deleted_at IS NULL DO UPDATE SET updated_at=assets.updated_at
       WHERE assets.status='ready'
       RETURNING id`, [workspaceId, shared.workspaceId, parentId ?? null, assetId],
    );
    return asset.rows[0]?.id;
  };
  const assetId = await copyAsset(original.assetId);
  if (!assetId) throw new HttpError(409, 'SHARED_VIDEO_NOT_READY');
  let coverAssetId: string | undefined;
  const coverId = original.metadata.coverAssetId;
  if (typeof coverId === 'string' && /^[0-9a-f-]{36}$/i.test(coverId)) {
    const cover = await client.query(`SELECT id FROM assets WHERE workspace_id=$1 AND id=$2
      AND status='ready' AND deleted_at IS NULL AND mime_type LIKE 'image/%' FOR SHARE`, [shared.workspaceId, coverId]);
    if (cover.rowCount) coverAssetId = await copyAsset(coverId, assetId);
  }
  const metadata = {
    storageReuse: 'shared_reference', sharedMaterialId: shared.id, sharedWorkspaceId: shared.workspaceId,
    originalSourceId: shared.id, mediaValidated: true, requiresIngest: false, downloadStatus: 'downloaded', coverAssetId,
    originalSourceUrl: original.metadata.originalSourceUrl ?? original.metadata.sourceUrl,
    copyrightStatus: original.metadata.copyrightStatus ?? 'unknown', copyrightHint: original.metadata.copyrightHint ?? '',
  };
  const material = await client.query<{ id: string }>(
    `INSERT INTO video_materials(workspace_id,product_id,asset_id,title,source_platform,creator_name,views,conversion_rate,duration_seconds,review_status,metadata)
     SELECT $1,$2,$3,title,source_platform,creator_name,views,conversion_rate,duration_seconds,review_status,$4::jsonb
     FROM video_materials WHERE workspace_id=$5 AND id=$6 RETURNING id`,
    [workspaceId, productId, assetId, JSON.stringify(metadata), shared.workspaceId, shared.id],
  );
  await syncMaterialResource(client,workspaceId,shared.id,assetId);
  return material.rows[0].id;
}
