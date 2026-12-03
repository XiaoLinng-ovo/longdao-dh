import type { MediaTimingPolicyVersion } from '../infrastructure/original-media-timing-policy.js';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { extractOriginalBoundaryFrames } from '../infrastructure/original-boundary-frames.js';
import { withMediaTaskProgress } from '../infrastructure/media-task-progress.js';
import type { OriginalContinuationBinding } from '../infrastructure/original-continuation.js';
import { readOriginalShotCache } from './original-shot-cache.js';

/** Only a completed, stored and validated predecessor can supply the next reference. */
export async function prepareOriginalTailReference(input: {
  workspaceId: string; taskId: string; variantIndex: number; previousShotIndex: number | null;
  fingerprint: string; reference: Buffer; mediaTimingPolicyVersion?: MediaTimingPolicyVersion; onProgress: () => Promise<void>; onStage?: (stage: string) => Promise<void>;
}) {
  const binding: OriginalContinuationBinding = { version: 'tail-reference-v1', mode: 'tail-reference', predecessor: null };
  await input.onProgress();
  if (input.previousShotIndex === null) return { reference: input.reference, binding };
  const state = (await query<{ asset: string | null; fingerprint: string | null; seconds: number }>(
    `SELECT s.asset_id AS asset,s.provider_config_fingerprint AS fingerprint,(a.metadata->>'requestedSeconds')::integer AS seconds
     FROM fission_original_shots s LEFT JOIN assets a ON a.id=s.asset_id AND a.workspace_id=s.workspace_id
     WHERE s.workspace_id=$1 AND s.task_id=$2 AND s.variant_index=$3 AND s.shot_index=$4`,
    [input.workspaceId, input.taskId, input.variantIndex, input.previousShotIndex]))?.rows[0];
  if (!state?.asset || state.fingerprint !== input.fingerprint) throw new HttpError(409, 'VIDEO_CONTINUATION_DEPENDENCY_CHANGED',
    `第 ${input.variantIndex} 版镜头 ${input.previousShotIndex} 尚未完成保存或原连接不匹配，已阻止后段生成；不会自动重做已付费镜头`);
  await input.onStage?.(`校验前段镜头 ${input.previousShotIndex} 并提取真实尾帧参考`);
  return withMediaTaskProgress(input.onProgress, async signal => {
    const cache = await readOriginalShotCache({ workspaceId: input.workspaceId, assetId: state.asset!, clipSeconds: state.seconds, mediaTimingPolicyVersion: input.mediaTimingPolicyVersion, backfill: false, signal });
    const extracted = await extractOriginalBoundaryFrames(cache.bytes, state.seconds, signal, input.mediaTimingPolicyVersion);
    if (extracted.manifest.sourceSha256 !== cache.boundaryFrames.sourceSha256 || extracted.manifest.last.pngSha256 !== cache.boundaryFrames.last.pngSha256) {
      throw new HttpError(409, 'VIDEO_CONTINUATION_DEPENDENCY_CHANGED', '前段视频或真实尾帧与记录不匹配，已阻止后段生成；不会自动重做已付费镜头');
    }
    binding.predecessor = { shotIndex: input.previousShotIndex!, assetId: state.asset!,
      videoSha256: extracted.manifest.sourceSha256, tailFrameSha256: extracted.manifest.last.pngSha256 };
    return { reference: extracted.lastFrame, binding };
  });
}
