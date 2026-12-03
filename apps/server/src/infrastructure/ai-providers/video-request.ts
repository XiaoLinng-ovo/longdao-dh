import sharp from 'sharp';
import { seedanceVersion } from './seedance-capabilities.js';

type VideoRequestConfig = { model: string; baseUrl: string; size: string; audioMode?: 'model-native' };

export function isLongdaoSeedance(config: Pick<VideoRequestConfig, 'model' | 'baseUrl'>) {
  try {
    return new URL(config.baseUrl).origin === 'https://ai.longdaoec.com' && seedanceVersion(config.model) !== undefined;
  } catch { return false; }
}

export function videoRequestSpec(config: VideoRequestConfig) {
  if (!isLongdaoSeedance(config)) {
    if (config.audioMode === 'model-native') throw Object.assign(new Error('当前视频连接尚未验证原生音频能力，请使用受支持的 Seedance 网关配置；不会自动改用独立配音'), { code: 'VIDEO_NATIVE_AUDIO_UNSUPPORTED' });
    return null;
  }
  const ratio = config.size === '720x1280' ? '9:16' : config.size === '1280x720' ? '16:9' : null;
  if (!ratio) throw new Error('Seedance gateway requires a supported 720p video size');
  return { resolution: '720p', ratio, operation: 'image-to-video', generateAudio: config.audioMode === 'model-native' } as const;
}

export async function validateSeedanceReference(reference: Buffer) {
  if (!reference.length || reference.length > 10 * 1024 * 1024) throw new Error('Seedance 商品参考图须为不超过 10 MiB 的单张 PNG');
  const metadata = await sharp(reference, { limitInputPixels: 4096 * 4096 }).metadata();
  if (metadata.format !== 'png' || !metadata.width || !metadata.height || metadata.width > 4096 || metadata.height > 4096 || (metadata.pages ?? 1) > 1) {
    throw new Error('Seedance 商品参考图须为单张 PNG，宽高均不超过 4096 像素');
  }
}
