import sharp from 'sharp';

type VideoRequestConfig = { model: string; baseUrl: string; size: string };

export function isLongdaoSeedance(config: Pick<VideoRequestConfig, 'model' | 'baseUrl'>) {
  try {
    return new URL(config.baseUrl).origin === 'https://ai.longdaoec.com' && /^seedance-2\.(?:0|5)(?:-[a-z0-9-]+)?$/.test(config.model.trim());
  } catch { return false; }
}

export function videoRequestSpec(config: VideoRequestConfig) {
  if (!isLongdaoSeedance(config)) return null;
  const ratio = config.size === '720x1280' ? '9:16' : config.size === '1280x720' ? '16:9' : null;
  if (!ratio) throw new Error('Seedance gateway requires a supported 720p video size');
  return { resolution: '720p', ratio, operation: 'image-to-video', generateAudio: false } as const;
}

export async function validateSeedanceReference(reference: Buffer) {
  if (!reference.length || reference.length > 10 * 1024 * 1024) throw new Error('Seedance 商品参考图须为不超过 10 MiB 的单张 PNG');
  const metadata = await sharp(reference, { limitInputPixels: 4096 * 4096 }).metadata();
  if (metadata.format !== 'png' || !metadata.width || !metadata.height || metadata.width > 4096 || metadata.height > 4096 || (metadata.pages ?? 1) > 1) {
    throw new Error('Seedance 商品参考图须为单张 PNG，宽高均不超过 4096 像素');
  }
}
