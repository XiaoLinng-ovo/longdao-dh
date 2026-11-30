import type { PoolClient } from 'pg';
import { getObjectStorage } from '../infrastructure/storage.js';
import { HttpError } from '../infrastructure/http.js';
import { publicAssetDeliverySql } from './output-delivery-policy.js';

type VideoAssetRow = {
  assetId: string;
  bucket: string | null;
  objectKey: string | null;
};

const notReady = () => new HttpError(409, 'MATERIAL_ASSET_NOT_READY', '素材对象尚未完成真实入库，暂不可使用');

// Analytics uses the same persisted eligibility rules; execution also checks storage.
export const VIDEO_MATERIAL_AVAILABLE_SQL = `
  a.status='ready'
  AND a.deleted_at IS NULL
  AND a.byte_size > 0
  AND a.mime_type LIKE 'video/%'
  AND COALESCE((a.metadata->>'requiresIngest')::boolean, false) = false
  AND COALESCE((vm.metadata->>'requiresIngest')::boolean, false) = false
  AND a.bucket IS NOT NULL
  AND ${publicAssetDeliverySql()} AND a.object_key IS NOT NULL`;

/** Validate the persisted file, not the legacy manual-review flag. */
export async function assertVideoAssetAvailable(client: PoolClient, workspaceId: string, assetId: string): Promise<VideoAssetRow> {
  const result = await client.query<VideoAssetRow>(
    `SELECT a.id AS "assetId", a.bucket, a.object_key AS "objectKey"
       FROM assets a
      WHERE a.workspace_id=$1
        AND a.id=$2
        AND a.status='ready'
        AND ${publicAssetDeliverySql()}
        AND a.deleted_at IS NULL
        AND a.byte_size > 0
        AND a.mime_type LIKE 'video/%'
        AND COALESCE((a.metadata->>'requiresIngest')::boolean, false) = false
        AND a.bucket IS NOT NULL
        AND a.object_key IS NOT NULL`,
    [workspaceId, assetId],
  );
  const asset = result.rows[0];
  if (!asset?.bucket || !asset.objectKey) throw notReady();
  if (!await getObjectStorage().headObject(asset.bucket, asset.objectKey)) throw notReady();
  return asset;
}

export async function assertVideoMaterialAvailable(
  client: PoolClient,
  workspaceId: string,
  materialId: string,
  productId: string,
): Promise<VideoAssetRow> {
  const result = await client.query<{ assetId: string | null }>(
    `SELECT vm.asset_id AS "assetId"
       FROM video_materials vm
       JOIN assets a ON a.id=vm.asset_id AND a.workspace_id=vm.workspace_id
      WHERE vm.workspace_id=$1
        AND vm.id=$2
        AND vm.product_id=$3
        AND ${VIDEO_MATERIAL_AVAILABLE_SQL}`,
    [workspaceId, materialId, productId],
  );
  const assetId = result.rows[0]?.assetId;
  if (!assetId) throw notReady();
  return assertVideoAssetAvailable(client, workspaceId, assetId);
}
