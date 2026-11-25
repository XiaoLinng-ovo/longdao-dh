import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { HttpError } from '../infrastructure/http.js';
import type { RecreationOptions } from '../infrastructure/recreation-options.js';
import { readProductImages } from './fission-original.js';

export async function validateRecreationBrand(c: PoolClient, workspaceId: string, options: RecreationOptions) {
  if (!options.preserveBrand) return;
  const row = await c.query(`SELECT id FROM assets WHERE id=$1 AND workspace_id=$2 AND asset_type='image'
    AND mime_type IN ('image/png','image/jpeg','image/webp') AND status='ready' AND deleted_at IS NULL
    AND byte_size>0 AND byte_size<=8388608 AND source_asset_id IS NULL AND COALESCE(metadata->>'kind','') NOT IN ('analysis-frame','appeal-private')`, [options.brandAssetId, workspaceId]);
  if (!row.rowCount) throw new HttpError(400, 'RECREATION_BRAND_UNAVAILABLE', '品牌图片不可用，请上传本工作区已授权的 PNG、JPEG 或 WebP 图片');
}
export async function readRecreationBrand(workspaceId: string, options: RecreationOptions, expected?: unknown) {
  if (!options.preserveBrand) return;
  const image = (await readProductImages(workspaceId, [options.brandAssetId!]))[0];
  const fingerprint = createHash('sha256').update(image.bytes).digest('hex');
  if (expected !== undefined && expected !== fingerprint) throw new HttpError(409, 'RECREATION_BRAND_CHANGED', '品牌图片内容已变化，请重新保存设置并确认计划');
  return { bytes: image.bytes, fingerprint };
}
