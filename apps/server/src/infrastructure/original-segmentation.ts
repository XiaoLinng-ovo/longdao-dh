import { VideoDurationError, videoClipDurations } from './ai-providers/video-duration.js';

export const originalTargetDurations = [...Array.from({ length: 13 }, (_, i) => i + 4), 20, 24, 30, 45, 60, 90, 120, 180];
export const maxOriginalShotSeconds = 12;

export function validateOriginalTargetSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 4 || value > 180) {
    throw new VideoDurationError('成片时长须为 4 至 180 秒整数');
  }
  return value;
}

export function originalShotDurations(model: string): number[] {
  return videoClipDurations(model).filter(seconds => seconds <= maxOriginalShotSeconds);
}

export type OriginalSegmentPlan = {
  targetDurationSeconds: number;
  mode: 'single' | 'segmented';
  allowedShotDurations: number[];
  segments: { index: number; startSeconds: number; endSeconds: number; durationSeconds: number }[];
};

/** A duration proposal, not a replacement for the confirmed creative storyboard. */
export function planOriginalSegments(value: unknown, model: string): OriginalSegmentPlan {
  const target = validateOriginalTargetSeconds(value);
  const allowed = originalShotDurations(model);
  const best: ({ cost: number; durations: number[] } | undefined)[] = new Array(target + 1);
  best[0] = { cost: 0, durations: [] };
  for (let total = 1; total <= target; total++) {
    for (const seconds of allowed) {
      const previous = best[total - seconds];
      if (!previous || previous.durations.length >= 45) continue;
      // Prefer balanced ~8s shots without tiny residual clips or excessive requests.
      const cost = previous.cost + 8 + (seconds - 8) ** 2;
      if (!best[total] || cost < best[total]!.cost) best[total] = { cost, durations: [...previous.durations, seconds] };
    }
  }
  const durations = allowed.includes(target) ? [target] : best[target]?.durations.sort((a, b) => b - a);
  if (!durations) throw new VideoDurationError('视频模型“' + model + '”无法按原始时长组合生成 ' + target + ' 秒成片。不会生成更长视频再压缩，请更换支持该时长的模型');
  let cursor = 0;
  return {
    targetDurationSeconds: target, mode: durations.length === 1 ? 'single' : 'segmented', allowedShotDurations: allowed,
    segments: durations.map((durationSeconds, index) => {
      const startSeconds = cursor;
      cursor += durationSeconds;
      return { index: index + 1, startSeconds, endSeconds: cursor, durationSeconds };
    }),
  };
}
