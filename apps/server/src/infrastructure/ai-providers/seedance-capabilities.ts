// Official request ranges, not editorial beat lengths. Gateway wire protocols are separate.
// https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh
export function seedanceVersion(model: string): '2.0' | '2.5' | undefined {
  const name = model.trim().toLowerCase().split('/').at(-1) ?? '';
  const match = /^(?:doubao-)?seedance-(2)[.-](0|5)(?:-[a-z0-9-]+)?$/.exec(name);
  return match ? match[2] === '0' ? '2.0' : '2.5' : undefined;
}

export function seedanceClipDurations(model: string): number[] | undefined {
  const version = seedanceVersion(model);
  return version ? Array.from({ length: (version === '2.0' ? 15 : 30) - 3 }, (_, i) => i + 4) : undefined;
}

// Decoder/schema envelope across supported models; actual requests must use model capabilities.
export const MAX_SUPPORTED_VIDEO_CLIP_SECONDS = 30;
export const MAX_DECODED_VIDEO_CLIP_SECONDS = MAX_SUPPORTED_VIDEO_CLIP_SECONDS + 1;
