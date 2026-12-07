import { createHash, randomUUID } from 'node:crypto';
import { withTransaction } from '../infrastructure/postgres.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { fetchCoverSource, type CoverImage } from './video-cover-source.js';
import { StorageOperationError } from '../infrastructure/storage-errors.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CachedCover = {
  bucket: string;
  objectKey: string;
  mimeType: string;
  bytes: Buffer;
};

const coverCacheInFlight = new Map<string, Promise<CachedCover>>();

export class CoverCacheWriteError extends Error {
  constructor(readonly image: CoverImage, cause: StorageOperationError) {
    super(cause.message, { cause });
    this.name = 'CoverCacheWriteError';
  }
}

/** Persist a remote cover so signed-URL expiry cannot break the material card. */
export async function cacheRemoteVideoCover(workspaceId: string, materialId: string, sourceCoverUrl: string): Promise<CachedCover> {
  const key = workspaceId + ':' + materialId;
  const requestKey = key + ':' + createHash('sha256').update(sourceCoverUrl).digest('hex');
  const pending = coverCacheInFlight.get(requestKey);
  if (pending) return pending;

  const task = (async () => {
    const image = await fetchCoverSource(sourceCoverUrl);
    const storage = getObjectStorage();
    const objectKey = workspaceId + '/video-materials/' + materialId + '/cover-' + randomUUID() + '.' + image.extension;
    let published: { bucket: string; objectKey: string; byteSize: number };
    try {
      const bucket = await storage.ensureBucket();
      published = await storage.putObject({ objectKey, bucket, body: image.bytes, mimeType: image.mimeType });
    } catch (error) {
      if (error instanceof StorageOperationError) throw new CoverCacheWriteError(image, error);
      throw error;
    }
    try {
      const cached = await withTransaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['video-cover-cache:' + key]);
        const current = await client.query<{ metadata: Record<string, unknown> | null }>(
          'SELECT metadata FROM video_materials WHERE workspace_id=$1 AND id=$2 FOR UPDATE',
          [workspaceId, materialId],
        );
        if (!current.rows[0]) throw new Error('VIDEO_MATERIAL_NOT_FOUND');
        if (current.rows[0].metadata?.archivedAt) throw new Error('VIDEO_MATERIAL_ARCHIVED');

        const existingId = current.rows[0].metadata?.coverAssetId;
        if (typeof existingId === 'string' && uuidPattern.test(existingId)) {
          const existing = await client.query<{ bucket: string; objectKey: string; mimeType: string }>(
            `SELECT bucket, object_key AS "objectKey", mime_type AS "mimeType" FROM assets
              WHERE workspace_id=$1 AND id=$2 AND status='ready' AND deleted_at IS NULL AND byte_size>0
                AND mime_type IN ('image/jpeg','image/png','image/webp','image/avif','image/gif')`,
            [workspaceId, existingId],
          );
          const asset = existing.rows[0];
          if (asset && await storage.checkObject(asset.bucket, asset.objectKey)) {
            return { ...asset, bytes: await storage.readObject(asset.bucket, asset.objectKey, 8 * 1024 * 1024) };
          }
        }

        const assetId = randomUUID();
        await client.query(
          `INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,status,metadata)
           VALUES($1,$2,$3,$4,$5,'thumbnail',$6,$7,$8,'ready',$9::jsonb)`,
          [
            assetId,
            workspaceId,
            storage.storageProvider,
            published.bucket,
            objectKey,
            image.mimeType,
            image.bytes.length,
            createHash('sha256').update(image.bytes).digest('hex'),
            JSON.stringify({ kind: 'video-cover-cache', sourceHost: new URL(sourceCoverUrl).hostname }),
          ],
        );
        await client.query(
          `UPDATE video_materials
              SET metadata=metadata || $3::jsonb, updated_at=now()
            WHERE workspace_id=$1 AND id=$2`,
          [workspaceId, materialId, JSON.stringify({ coverAssetId: assetId, coverSource: 'remote-cover-cache', coverCacheStatus: 'ready' })],
        );
        return { bucket: published.bucket, objectKey, mimeType: image.mimeType, bytes: image.bytes };
      });
      if (cached.bucket !== published.bucket || cached.objectKey !== published.objectKey) {
        await storage.deleteObject(published.bucket, published.objectKey);
      }
      return cached;
    } catch (error) {
      await storage.deleteObject(published.bucket, published.objectKey);
      throw error;
    }
  })();

  coverCacheInFlight.set(requestKey, task);
  try {
    return await task;
  } finally {
    if (coverCacheInFlight.get(requestKey) === task) coverCacheInFlight.delete(requestKey);
  }
}
