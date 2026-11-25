import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from '../infrastructure/http.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { storageOperationError } from '../infrastructure/storage-errors.js';
import { productMainImageUrl, readMainProductImage } from './fission-product-reference.js';
import { detectCoverImage } from './video-cover-source.js';

type Image = Awaited<ReturnType<typeof readMainProductImage>> & {
  assetId?: string;
  sourceVersion: string;
  cacheStatus: 'stored' | 'source-only';
  cacheWarning?: 'STORAGE_CAPACITY_EXCEEDED' | 'PRODUCT_MAIN_IMAGE_CACHE_UNAVAILABLE';
};
const pendingImages = new Map<string, Promise<Image>>();
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

/** Preview and generation share a workspace-owned snapshot, never an expiring remote URL alone. */
export async function readCachedProductMainImage(workspaceId: string, productId: string,
  download?: Parameters<typeof readMainProductImage>[1]): Promise<Image> {
  const product = (await query<{ metadata: Record<string, unknown> | null }>(
    `SELECT metadata FROM products WHERE workspace_id=$1 AND id=$2 AND status='active'`, [workspaceId, productId],
  ))?.rows[0];
  if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
  const source = productMainImageUrl(product.metadata?.imageUrl);
  if (!source) throw new HttpError(404, 'PRODUCT_MAIN_IMAGE_UNAVAILABLE', '商品没有有效主图，请上传商品参考图');
  const sourceHash = createHash('sha256').update(source).digest('hex');
  const key = `${workspaceId}:${productId}:${sourceHash}`;
  const pending = pendingImages.get(key);
  if (pending) return pending;
  const task = (async () => {
    const storage = getObjectStorage();
    const cached = record(product.metadata?.mainImageCache);
    if (cached.sourceHash === sourceHash && typeof cached.assetId === 'string') {
      const asset = (await query<{ bucket: string; objectKey: string; byteSize: string; checksum: string }>(
        `SELECT bucket,object_key AS "objectKey",byte_size AS "byteSize",checksum FROM assets WHERE id::text=$1 AND workspace_id=$2
          AND asset_type='image' AND status='ready' AND deleted_at IS NULL AND byte_size>0 AND byte_size<=8388608
          AND metadata->>'kind'='product-main-image' AND metadata->>'productId'=$3 AND metadata->>'sourceHash'=$4`,
        [cached.assetId, workspaceId, productId, sourceHash],
      ))?.rows[0];
      if (asset) {
        try {
          const bytes = await storage.readObject(asset.bucket, asset.objectKey, 8 * 1024 * 1024);
          const format = detectCoverImage(bytes);
          if (format && bytes.length === Number(asset.byteSize) && createHash('sha256').update(bytes).digest('hex') === asset.checksum) {
            return { bytes, mimeType: format.mimeType, assetId: cached.assetId, sourceVersion: sourceHash, cacheStatus: 'stored' as const };
          }
        } catch { /* A missing or damaged cache is repaired from the actual product source below. */ }
      }
    }
    const image = await readMainProductImage(source, download).catch(() => {
      throw new HttpError(503, 'PRODUCT_MAIN_IMAGE_FETCH_FAILED', '商品主图源暂时无法读取，请重新加载；仍失败时可上传商品参考图');
    });
    const format = detectCoverImage(image.bytes)!;
    const assetId = randomUUID();
    const objectKey = `${workspaceId}/product-reference/${productId}/main-${assetId}.${format.extension}`;
    let bucket: string;
    try {
      bucket = await storage.ensureBucket();
      await storage.putObject({ bucket, objectKey, body: image.bytes, mimeType: image.mimeType });
    } catch (error) {
      const latest = (await query<{ metadata: Record<string, unknown> | null }>(
        `SELECT metadata FROM products WHERE workspace_id=$1 AND id=$2 AND status='active'`, [workspaceId, productId],
      ))?.rows[0];
      if (!latest) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      if (productMainImageUrl(latest.metadata?.imageUrl) !== source) throw new HttpError(409, 'PRODUCT_MAIN_IMAGE_CHANGED', '商品主图已更新，请重新加载');
      // Storage must not hide a verified image; do not pretend the snapshot was saved.
      return { ...image, sourceVersion: sourceHash, cacheStatus: 'source-only' as const,
        cacheWarning: storageOperationError(error).code === 'STORAGE_CAPACITY_EXCEEDED'
          ? 'STORAGE_CAPACITY_EXCEEDED' as const : 'PRODUCT_MAIN_IMAGE_CACHE_UNAVAILABLE' as const };
    }
    try {
      await withTransaction(async client => {
        const current = (await client.query<{ metadata: Record<string, unknown> | null }>(
          `SELECT metadata FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR UPDATE`, [workspaceId, productId],
        )).rows[0];
        if (!current) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
        if (productMainImageUrl(current.metadata?.imageUrl) !== source) {
          throw new HttpError(409, 'PRODUCT_MAIN_IMAGE_CHANGED', '商品主图已更新，请重新加载');
        }
        await client.query(`INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,status,metadata)
          VALUES($1,$2,$3,$4,$5,'image',$6,$7,$8,'ready',$9::jsonb)`, [assetId, workspaceId, storage.storageProvider,
          bucket, objectKey, image.mimeType, image.bytes.length, createHash('sha256').update(image.bytes).digest('hex'),
          JSON.stringify({ kind: 'product-main-image', productId, sourceHash })]);
        await client.query(`UPDATE products SET metadata=jsonb_set(COALESCE(metadata,'{}'::jsonb),'{mainImageCache}',$3::jsonb)
          WHERE workspace_id=$1 AND id=$2`, [workspaceId, productId, JSON.stringify({ assetId, sourceHash })]);
      });
    } catch (error) {
      await storage.deleteObject(bucket, objectKey);
      throw error;
    }
    return { ...image, assetId, sourceVersion: sourceHash, cacheStatus: 'stored' as const };
  })();
  pendingImages.set(key, task);
  try { return await task; }
  finally { if (pendingImages.get(key) === task) pendingImages.delete(key); }
}
