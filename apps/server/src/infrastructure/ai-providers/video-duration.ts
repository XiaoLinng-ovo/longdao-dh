const projectDurations = Array.from({ length: 12 }, (_, index) => index + 1);

export class VideoDurationError extends Error {
  readonly code = 'VIDEO_DURATION_UNSUPPORTED';
  constructor(message: string) { super(message); this.name = 'VideoDurationError'; }
}

export function videoClipDurations(model: string): number[] {
  const name = model.trim().toLowerCase().split('/').at(-1) ?? '';
  if (/^seedance-2\.(?:0|5)(?:-[a-z0-9-]+)?$/.test(name)) {
    return Array.from({ length: name.startsWith('seedance-2.5') ? 27 : 12 }, (_, index) => index + 4);
  }
  if (/^sora-2(?:-pro)?(?:-[0-9]{4}-[0-9]{2}-[0-9]{2})?$/.test(name)) return [4, 8, 12];
  if (name === 'minimax-h3-max') return projectDurations.filter(seconds => seconds >= 5);
  if (/^minimax-h3(?:-highspeed|-lite)?$/.test(name)) return projectDurations.filter(seconds => seconds >= 4);
  // Unknown compatible gateways receive the exact duration, never guessed rounding.
  return [...projectDurations];
}

export function exactVideoClipSeconds(seconds: number, model = ''): number {
  const allowed = videoClipDurations(model);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > Math.max(...allowed)) throw new VideoDurationError('镜头时长须为 1 至 ' + Math.max(...allowed) + ' 秒整数');
  if (!allowed.includes(seconds)) throw new VideoDurationError('视频模型“' + model + '”不支持 ' + seconds + ' 秒镜头，当前可用档位：' + allowed.join('、') + ' 秒。不会自动延长生成时长，请更换模型或重新生成分镜');
  return seconds;
}

export function assertVideoTargetDuration(seconds: number, model: string): void {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 180) throw new VideoDurationError('成片时长须为 1 至 180 秒整数');
  const allowed = videoClipDurations(model);
  const reachable = new Array<number>(seconds + 1).fill(Infinity);
  reachable[0] = 0;
  for (let total = 1; total <= seconds; total++) {
    for (const clip of allowed) if (clip <= total) reachable[total] = Math.min(reachable[total], reachable[total - clip] + 1);
  }
  if (reachable[seconds] > 45) throw new VideoDurationError('视频模型“' + model + '”无法按原始时长组合生成 ' + seconds + ' 秒成片。不会生成更长视频再压缩，请更换支持该时长的模型');
}

export function assertVideoPlanDurations(plans: { shots: { durationSeconds: number }[] }[], model: string, submittedShots: ReadonlySet<string> = new Set()): void {
  for (const [variant, plan] of plans.entries()) {
    for (const [index, shot] of plan.shots.entries()) {
      // New provider limits must not invalidate a job already submitted and paid for.
      if (submittedShots.has((variant + 1) + ':' + (index + 1))) continue;
      try { exactVideoClipSeconds(shot.durationSeconds, model); }
      catch (error) {
        if (error instanceof VideoDurationError) throw new VideoDurationError('第 ' + (variant + 1) + ' 版第 ' + (index + 1) + ' 个镜头：' + error.message);
        throw error;
      }
    }
  }
}
