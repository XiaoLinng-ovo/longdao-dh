export type RecreationOptions = {
  version: 1; durationSeconds: number; aspectRatio: '9:16' | '16:9' | '1:1' | '3:4' | '4:3';
  resolution: '480p' | '720p' | '1080p'; targetPlatform: 'general' | 'douyin' | 'kuaishou' | 'xiaohongshu' | 'tiktok' | 'youtube';
  language: 'zh-CN' | 'en-US' | 'ja-JP'; voiceover: boolean; soundEffects: boolean;
  preserveBrand: boolean; brandAssetId?: string; transitionMode: 'cut' | 'tail-reference';
  timingMode?: 'preserve-native' | 'strict';
};
const keys = ['version', 'durationSeconds', 'aspectRatio', 'resolution', 'targetPlatform', 'language', 'voiceover', 'soundEffects', 'preserveBrand', 'brandAssetId', 'transitionMode', 'timingMode'];
export function recreationOptions(value: unknown): RecreationOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('生成设置格式无效');
  const p = value as Record<string, unknown>;
  if (Object.keys(p).some(key => !keys.includes(key)) || p.version !== 1 ||
      !Number.isSafeInteger(p.durationSeconds) || Number(p.durationSeconds) < 4 || Number(p.durationSeconds) > 180 ||
      !['9:16', '16:9', '1:1', '3:4', '4:3'].includes(p.aspectRatio as string) ||
      !['480p', '720p', '1080p'].includes(p.resolution as string) ||
      !['general', 'douyin', 'kuaishou', 'xiaohongshu', 'tiktok', 'youtube'].includes(p.targetPlatform as string) ||
      !['zh-CN', 'en-US', 'ja-JP'].includes(p.language as string) ||
      !['voiceover', 'soundEffects', 'preserveBrand'].every(key => typeof p[key] === 'boolean') ||
      !['cut', 'tail-reference'].includes(p.transitionMode as string) ||
      (p.timingMode !== undefined && !['preserve-native', 'strict'].includes(p.timingMode as string))) throw new Error('生成设置包含无效或不支持的参数');
  // Foreign-language text is supported; no unverified multilingual TTS capability is advertised.
  if (p.voiceover && p.language !== 'zh-CN') throw new Error('外语配音尚未验证，请关闭配音后生成外语字幕视频');
  if (p.preserveBrand ? typeof p.brandAssetId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(p.brandAssetId) : p.brandAssetId !== undefined) {
    throw new Error('保留品牌标识需要选择已授权的品牌图片');
  }
  return Object.fromEntries(keys.filter(key => p[key] !== undefined).map(key => [key, p[key]])) as RecreationOptions;
}
export function recreationOptionsKey(value: unknown): string {
  return value === undefined ? 'legacy' : JSON.stringify(recreationOptions(value));
}
export function recreationOutputSize(options: RecreationOptions): string {
  const short = { '480p': 480, '720p': 720, '1080p': 1080 }[options.resolution];
  const [w, h] = options.aspectRatio.split(':').map(Number);
  return `${Math.round(short * w / Math.min(w, h) / 2) * 2}x${Math.round(short * h / Math.min(w, h) / 2) * 2}`;
}
export function recreationSourceSize(options: RecreationOptions): '720x1280' | '1280x720' {
  return ['16:9', '4:3'].includes(options.aspectRatio) ? '1280x720' : '720x1280';
}
export function defaultRecreationOptions(settings: { durationSeconds: number; size: string; transitionMode?: 'cut' | 'tail-reference' }): RecreationOptions {
  return { version: 1, durationSeconds: settings.durationSeconds, aspectRatio: settings.size === '1280x720' ? '16:9' : '9:16',
    resolution: '720p', targetPlatform: 'general', language: 'zh-CN', voiceover: true, soundEffects: false, preserveBrand: false, transitionMode: settings.transitionMode ?? 'cut' };
}
export function assertRecreationOptionBinding(parameters: Record<string, unknown>): RecreationOptions | undefined {
  if (parameters.recreationOptions === undefined) return;
  const options = recreationOptions(parameters.recreationOptions);
  if (parameters.durationSeconds !== options.durationSeconds || parameters.size !== recreationSourceSize(options) || parameters.transitionMode !== options.transitionMode) {
    throw new Error('任务参数与生成设置不一致，请重新确认计划');
  }
  if (options.preserveBrand && (typeof parameters.brandFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(parameters.brandFingerprint))) throw new Error('品牌图片校验信息缺失');
  return options;
}
