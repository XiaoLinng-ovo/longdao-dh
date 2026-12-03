import { VideoDurationError, videoClipDurations } from './ai-providers/video-duration.js';

export const originalTargetDurations = [...Array.from({ length: 13 }, (_, i) => i + 4), 20, 24, 30, 45, 60, 90, 120, 180];

export function validateOriginalTargetSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 4 || value > 180) {
    throw new VideoDurationError('成片时长须为 4 至 180 秒整数');
  }
  return value;
}

export function originalShotDurations(model: string): number[] {
  return videoClipDurations(model);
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
  // Keep alternatives by shot count so fast-cut proposals remain reachable under the 45-shot cap.
  const best: ({ cost: number; durations: number[] } | undefined)[][] = Array.from({ length: 46 }, () => new Array(target + 1));
  best[0][0] = { cost: 0, durations: [] };
  for (let count = 1; count <= 45; count++) {
    for (let total = 1; total <= target; total++) {
      for (const seconds of allowed) {
        if (seconds > total) continue;
        const previous = best[count - 1][total - seconds];
        if (!previous) continue;
        // Cuts live inside clips. Prefer fewer paid requests, then balanced clip lengths.
        const cost = previous.cost + 100000 + seconds ** 2;
        if (!best[count][total] || cost < best[count][total]!.cost) best[count][total] = { cost, durations: [...previous.durations, seconds] };
      }
    }
  }
  const selected = best.map(row => row[target]).filter((entry): entry is { cost: number; durations: number[] } => entry !== undefined)
    .sort((a, b) => a.cost - b.cost || a.durations.length - b.durations.length)[0];
  const durations = selected?.durations.sort((a, b) => b - a);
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
