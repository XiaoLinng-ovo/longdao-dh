import { MAX_DECODED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';
export type MediaTimingPolicyVersion = 1 | 2 | 3;
export const MEDIA_TIMING_REVIEW_REQUIRED = 'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED';
export const MEDIA_SHOT_TOLERANCE_SECONDS = 0.25;

/** Absence means the legacy policy, never a mid-flight policy upgrade. */
export function mediaTimingPolicyVersion(value: unknown): MediaTimingPolicyVersion {
  if (value === undefined || value === 1) return 1;
  if (value === 2) return 2;
  if (value === 3) return 3;
  throw Object.assign(new Error('冻结的媒体时长策略版本不受支持，未提交新镜头'), { code: 'MEDIA_TIMING_POLICY_UNSUPPORTED' });
}

export function mediaTotalTolerance(targetSeconds: number, version: MediaTimingPolicyVersion = 2, clipCount?: number): number {
  if (!Number.isFinite(targetSeconds) || targetSeconds < 4 || targetSeconds > 180)
    throw Object.assign(new Error('媒体时长策略缺少有效的目标总时长'), { code: 'MEDIA_TIMING_TARGET_INVALID' });
  if (version === 3) {
    if (!Number.isSafeInteger(clipCount) || clipCount! < 1 || clipCount! > Math.floor(targetSeconds / 4))
      throw Object.assign(new Error('Seedance 媒体时长策略缺少有效的生成片段数量'), { code: 'MEDIA_TIMING_TARGET_INVALID' });
    // Official duration is floor(frames / 24). Each clip can carry a fractional-second tail.
    return clipCount!;
  }
  return Math.min(3, Math.max(1, targetSeconds * 0.05));
}

/** An ambiguous upstream seconds field is evidence, not a new request tier or billing receipt. */
export function reportedMediaSeconds(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!(typeof value === 'number' || typeof value === 'string' && /^[0-9]+(?:[.][0-9]+)?$/.test(value.trim()))) return NaN;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_DECODED_VIDEO_CLIP_SECONDS ? seconds : NaN;
}

export type MediaDurationReceipt = {
  version: 2 | 3; clipCount?: number; targetSeconds: number; outputSeconds: number; measuredSeconds: number; adjustmentSeconds: number;
  totalToleranceSeconds: number; timingMode: 'preserve-native' | 'strict';
  warningCodes: ('MEDIA_DURATION_ADAPTED')[];
};

export function mediaDurationReceipt(targetSeconds: number, outputSeconds: number, strict: boolean, measuredSeconds = outputSeconds, version: 2 | 3 = 2, clipCount?: number): MediaDurationReceipt {
  const totalToleranceSeconds = mediaTotalTolerance(targetSeconds, version, clipCount);
  const adjustmentSeconds = outputSeconds - targetSeconds;
  if (!Number.isFinite(measuredSeconds) || Math.abs(measuredSeconds - outputSeconds) > 0.05 || !Number.isFinite(outputSeconds) || adjustmentSeconds < -1e-6 || adjustmentSeconds > (strict ? 0 : totalToleranceSeconds) + 1e-6)
    throw Object.assign(new Error('成片时长待核对，原始片段已保留，不会自动重新付费生成'), { code: MEDIA_TIMING_REVIEW_REQUIRED });
  return { version, ...(version === 3 ? { clipCount } : {}), targetSeconds, outputSeconds, measuredSeconds, adjustmentSeconds, totalToleranceSeconds,
    timingMode: strict ? 'strict' : 'preserve-native', warningCodes: adjustmentSeconds > 1e-6 ? ['MEDIA_DURATION_ADAPTED'] : [] };
}

/** A receipt raises only the media bound, never the supported request duration. */
export function validateMediaDurationReceipt(value: MediaDurationReceipt): void {
  const expected = mediaDurationReceipt(value.targetSeconds, value.outputSeconds, value.timingMode === 'strict', value.measuredSeconds, value.version, value.clipCount);
  if (!Number.isFinite(value.measuredSeconds) || !Number.isFinite(value.adjustmentSeconds) || ![2, 3].includes(value.version) || !['strict', 'preserve-native'].includes(value.timingMode) ||
    Math.abs(value.adjustmentSeconds - expected.adjustmentSeconds) > 1e-6 || value.totalToleranceSeconds !== expected.totalToleranceSeconds ||
    JSON.stringify(value.warningCodes) !== JSON.stringify(expected.warningCodes))
    throw Object.assign(new Error('成片时长凭据与执行计划不一致'), { code: 'MEDIA_TIMING_RECEIPT_INVALID' });
}

/** Only a verified native timing receipt can extend local assembly bounds. */
export function mediaAssemblyMaxSeconds(receipt?: MediaDurationReceipt): number {
  if (!receipt) return 180;
  validateMediaDurationReceipt(receipt);
  return receipt.outputSeconds;
}

export function durationRepairUpgrade(parameters: Record<string, unknown>, errorCode: string | null | undefined): boolean {
  return parameters.renderMode === 'ai-original' && (parameters.mediaTimingPolicyVersion === undefined ||
    parameters.mediaTimingPolicyVersion === 2 && parameters.audioMode === 'model-native') &&
    ['VIDEO_PROVIDER_DURATION_MISMATCH', 'ORIGINAL_NATIVE_DURATION_MISMATCH', 'ORIGINAL_NATIVE_ADJUSTMENT_LIMIT',
      MEDIA_TIMING_REVIEW_REQUIRED, 'VIDEO_SHOT_DURATION_CHANGED', 'VIDEO_SHOT_BOUNDARY_INVALID'].includes(errorCode ?? '');
}
