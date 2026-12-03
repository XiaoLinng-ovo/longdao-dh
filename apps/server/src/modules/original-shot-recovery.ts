import type { MediaTimingPolicyVersion } from '../infrastructure/original-media-timing-policy.js';
import type { NativeAudioDirection } from '../infrastructure/original-execution.js';
import { inspectNativeBytes, planNativeTiming, OriginalNativeMediaError } from '../infrastructure/original-native-media.js';
import { ORIGINAL_FRAME_RATE } from '../infrastructure/original-timing.js';
import type { VideoConfig } from '../infrastructure/ai-providers/video.js';
import { HttpError } from '../infrastructure/http.js';
import type { OriginalPlan, ProductBrief } from '../infrastructure/original-plan.js';
import { query } from '../infrastructure/postgres.js';
import { readOriginalShotCache } from './original-shot-cache.js';
import { originalShotIdentity, videoExecutionFingerprint } from './original-shot-service.js';
import { withMediaTaskProgress } from '../infrastructure/media-task-progress.js';
import { originalTransitionMode, continuationBinding } from '../infrastructure/original-continuation.js';
import { prepareOriginalTailReference } from './original-tail-reference.js';

type Checkpoint = {
  variant: number; shot: number; planHash: string;
job: string | null; asset: string | null; fingerprint: string | null; binding: unknown; attemptStatus?: string;
};

/** Read every existing checkpoint before any new speech/video request. Never repairs or submits. */
export async function preflightOriginalShots(input: {
  workspaceId: string; taskId: string; plans: OriginalPlan[]; brief: ProductBrief; config: VideoConfig; nativeDirections?: NativeAudioDirection[]; exactDuration?: boolean; mediaTimingPolicyVersion?: MediaTimingPolicyVersion;
  onStage?: (stage: string) => Promise<void>;
  onProgress?: () => Promise<void>;
}) {
  await input.onProgress?.();
  const result = await query<Checkpoint>(
    `SELECT variant_index AS variant,shot_index AS shot,plan_hash AS "planHash",
      provider_job_id AS job,asset_id AS asset,provider_config_fingerprint AS fingerprint,continuation_binding AS binding,(SELECT status FROM original_shot_attempts WHERE id=current_attempt_id) AS "attemptStatus"
     FROM fission_original_shots WHERE workspace_id=$1 AND task_id=$2 ORDER BY variant_index,shot_index`,
    [input.workspaceId, input.taskId]);
  if (!result) throw new HttpError(503, 'VIDEO_RECOVERY_UNAVAILABLE', '无法读取镜头断点，已停止生成');
  const expected = new Map(input.plans.flatMap((plan, index) => plan.shots.map(shot => [`${index + 1}:${shot.index}`, shot] as const)));
  const summary = { totalShots: expected.size, reusableShots: 0, resumableShots: 0,
    newShots: expected.size - result.rows.length, legacyBoundaryShots: 0 };
  const fingerprint = videoExecutionFingerprint(input.config);
  const tail = originalTransitionMode(input.config.transitionMode) === 'tail-reference';
  const affected = (state: Checkpoint) => tail
    ? `；受影响范围：第 ${state.variant} 版镜头 ${state.shot} 至 ${input.plans[state.variant - 1]?.shots.at(-1)?.index ?? state.shot}` : '';
  // Check all identities before potentially expensive local decoding of legacy files.
  for (const state of result.rows) {
    const location = `第 ${state.variant} 版镜头 ${state.shot}`;
    const fail = (code: string, reason: string): never => {
      throw new HttpError(409, code, `${location}：${reason}${affected(state)}；全任务预检未通过，未开始新的配音或视频生成，不会自动重做已付费镜头`);
    };
    if (!state.job && !state.asset && state.attemptStatus !== 'prepared') fail('VIDEO_SUBMISSION_UNCERTAIN', '上次提交结果不明确，请先核对服务商任务');
    if (state.fingerprint !== fingerprint) fail('VIDEO_RESUME_CONFIG_CHANGED', '原视频连接无法确认或执行配置已变更');
    const shot = expected.get(`${state.variant}:${state.shot}`)
      ?? fail('VIDEO_SHOT_PLAN_CHANGED', '原镜头不在当前分镜中，请核对原任务');
    let continuation;
    if (tail) {
      try { continuation = continuationBinding(state.binding); }
      catch { fail('VIDEO_CONTINUATION_DEPENDENCY_CHANGED', '尾帧接续断点缺失或版本不匹配'); }
      if (shot.index === 1 ? continuation!.predecessor !== null : continuation!.predecessor?.shotIndex !== shot.index - 1) {
        fail('VIDEO_CONTINUATION_DEPENDENCY_CHANGED', '前后镜头依赖位置不匹配');
      }
    }
    const identity = originalShotIdentity({ shot, brief: input.brief, config: { ...input.config, nativeAudio: input.nativeDirections?.[state.variant-1] }, continuation });
    if (state.planHash !== identity.hash && (tail || Boolean(input.config.audioMode) || state.planHash !== identity.legacyHash)) {
      fail('VIDEO_SHOT_PLAN_CHANGED', '已提交镜头与当前脚本、商品资料或模型不一致，请确认后创建新任务');
    }
  }
  const nativeAdjustment = new Map<number, number>();
  for (const state of result.rows) {
    if (!state.asset) { summary.resumableShots++; continue; }
    const location = `第 ${state.variant} 版镜头 ${state.shot}`;
    await input.onStage?.(`全任务恢复预检 · ${location}`);
    const identity = originalShotIdentity({ shot: expected.get(`${state.variant}:${state.shot}`)!, brief: input.brief, config: input.config });
    const seconds = identity.requestedSeconds;
    const clipSeconds = state.planHash === identity.legacyHash ? (seconds <= 4 ? 4 : seconds <= 8 ? 8 : 12) : seconds;
    await withMediaTaskProgress(input.onProgress, async signal => {
      try {
        const cache = await readOriginalShotCache({ workspaceId: input.workspaceId, assetId: state.asset!, clipSeconds, mediaTimingPolicyVersion: input.mediaTimingPolicyVersion, backfill: false, signal });
        if (input.config.audioMode === 'model-native') {
          const measurement = await inspectNativeBytes(cache.bytes, state.shot, signal);
          const plan = input.plans[state.variant - 1];
          const requestedBefore = plan.shots.filter(shot => shot.index < state.shot).reduce((sum, shot) => sum + shot.durationSeconds, 0);
          const accumulated = nativeAdjustment.get(state.variant) ?? 0;
          const { report } = planNativeTiming({ measurement, requestedSeconds: seconds, shotIndex: state.shot,
            startFrame: Math.round((requestedBefore + accumulated) * ORIGINAL_FRAME_RATE), cumulativeAdjustmentSeconds: accumulated,
            exact: input.exactDuration === true, mediaTimingPolicyVersion: input.mediaTimingPolicyVersion, clipCount: plan.shots.length, totalRequestedSeconds: plan.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0) });
          nativeAdjustment.set(state.variant, report.cumulativeAdjustmentSeconds);
        }
        summary.reusableShots++;
        if (cache.missingBoundaryRecord) summary.legacyBoundaryShots++;
      } catch (error) {
        if (error instanceof OriginalNativeMediaError) { error.details.variantIndex = state.variant; throw error; }
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'VIDEO_SHOT_CACHE_INVALID';
        const reason = error instanceof Error ? error.message : '镜头缓存验证失败';
        signal?.throwIfAborted();
        throw new HttpError(409, code, `${location}：${reason}${affected(state)}；全任务预检未通过，未开始新的配音或视频生成，不会自动重做已付费镜头`);
      }
    });
  }
  if (tail) for (const state of result.rows) {
    try {
      const prepared = await prepareOriginalTailReference({ workspaceId: input.workspaceId, taskId: input.taskId,
        variantIndex: state.variant, previousShotIndex: state.shot === 1 ? null : state.shot - 1,
        fingerprint, reference: Buffer.alloc(0), mediaTimingPolicyVersion: input.mediaTimingPolicyVersion, onProgress: input.onProgress ?? (async () => undefined), onStage: input.onStage });
      if (JSON.stringify(continuationBinding(state.binding)) !== JSON.stringify(prepared.binding)) throw new Error('前段视频、尾帧或素材身份已变化');
    } catch (error) {
      await input.onProgress?.();
      throw new HttpError(409, 'VIDEO_CONTINUATION_DEPENDENCY_CHANGED', `${error instanceof Error ? error.message : '尾帧接续依赖不匹配'}${affected(state)}；全任务预检未通过，未开始新的配音或视频生成，不会自动重做已付费镜头`);
    }
  }
  return summary;
}
