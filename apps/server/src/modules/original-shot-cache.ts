import { mediaTimingPolicyVersion, type MediaTimingPolicyVersion } from '../infrastructure/original-media-timing-policy.js';
import { assertOriginalBoundarySource, extractOriginalBoundaryFrames } from '../infrastructure/original-boundary-frames.js';
import { HttpError } from '../infrastructure/http.js';
import { query } from '../infrastructure/postgres.js';
import { getObjectStorage } from '../infrastructure/storage.js';

export async function readOriginalShotCache(input: {
  workspaceId: string; assetId: string; clipSeconds: number; backfill: boolean; mediaTimingPolicyVersion?: MediaTimingPolicyVersion;
  onStage?: (stage: string) => Promise<void>;
  signal?: AbortSignal;
}) {
  const signal = input.signal;
  signal?.throwIfAborted();
  const { workspaceId, assetId, clipSeconds } = input;
  const asset = (await query<{ bucket: string; objectKey: string; boundaryFrames: unknown; hasBoundaryFrames: boolean }>(
    `SELECT bucket,object_key AS "objectKey",metadata->'boundaryFrames' AS "boundaryFrames",
      COALESCE(metadata,'{}'::jsonb) ? 'boundaryFrames' AS "hasBoundaryFrames"
     FROM assets WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL`,
    [assetId, workspaceId]))?.rows[0];
  signal?.throwIfAborted();
  if (!asset) throw new HttpError(409, 'VIDEO_SHOT_ASSET_UNAVAILABLE', '已生成镜头已被移除或不可用，请核对原素材');
  let bytes: Buffer;
  try { bytes = await getObjectStorage().readObject(asset.bucket, asset.objectKey, 100 * 1024 * 1024); }
  catch {
    signal?.throwIfAborted();
    throw new HttpError(409, 'VIDEO_SHOT_CACHE_UNREADABLE', '无法读取已生成镜头，请检查原文件及对象存储；不会重新提交付费生成');
  }
  signal?.throwIfAborted();
  let boundaryFrames = asset.boundaryFrames;
  const missingBoundaryRecord = !asset.hasBoundaryFrames;
  if (missingBoundaryRecord) {
    await input.onStage?.(input.backfill ? '补齐历史镜头首尾帧记录' : '本地验证历史镜头首尾帧');
    let extracted;
    try { extracted = await extractOriginalBoundaryFrames(bytes, clipSeconds, signal, input.mediaTimingPolicyVersion); }
    catch {
      signal?.throwIfAborted();
      throw new HttpError(409, 'VIDEO_SHOT_BOUNDARY_INVALID', '历史镜头无法通过本地首尾帧及时长验证，请核对原文件');
    }
    boundaryFrames = extracted.manifest;
    if (input.backfill) {
      signal?.throwIfAborted();
      // Preserve paid checkpoint identity and any manifest saved by a concurrent writer.
      await query(`UPDATE assets SET metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('boundaryFrames',$3::jsonb)
        WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL AND metadata->'boundaryFrames' IS NULL`,
      [assetId, workspaceId, JSON.stringify(boundaryFrames)]);
      signal?.throwIfAborted();
      const saved = (await query<{ boundaryFrames: unknown }>(
        `SELECT metadata->'boundaryFrames' AS "boundaryFrames" FROM assets
         WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL`, [assetId, workspaceId]))?.rows[0];
      if (!saved) throw new HttpError(409, 'VIDEO_SHOT_ASSET_UNAVAILABLE', '已生成镜头已被移除，已停止复用');
      boundaryFrames = saved.boundaryFrames;
    }
  }
  signal?.throwIfAborted();
  assertOriginalBoundarySource(bytes, boundaryFrames, input.mediaTimingPolicyVersion);
  if (mediaTimingPolicyVersion(input.mediaTimingPolicyVersion) === 1 && Math.abs(boundaryFrames.durationSeconds - clipSeconds) > 0.5) {
    throw new HttpError(409, 'VIDEO_SHOT_DURATION_CHANGED', '已生成镜头的首尾帧记录与请求时长不一致，已停止复用');
  }
  return { bytes, boundaryFrames, missingBoundaryRecord };
}
