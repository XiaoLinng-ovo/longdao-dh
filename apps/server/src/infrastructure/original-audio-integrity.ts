import { createHash } from 'node:crypto';
import { open, readFile, stat } from 'node:fs/promises';
import { mediaTool, localVideoFormats } from './speech-media.js';
import { withMediaTaskProgress } from './media-task-progress.js';
import { ORIGINAL_MAX_RENDERED_SEGMENT_SECONDS } from './original-timing.js';
import { mediaAssemblyMaxSeconds, type MediaDurationReceipt } from './original-media-timing-policy.js';

export const ORIGINAL_AUDIO_RATE = 48000;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = CHANNELS * 2;
export type OriginalAudioPlan = {
  sampleRate: 48000; channels: 2; sampleCount: number; pcmSha256: string;
  segments: { index: number; startSample: number; sampleCount: number; pcmSha256: string }[];
};
export type OriginalAudioIntegrity = OriginalAudioPlan & {
  version: 'continuous-audio-v1'; status: 'verified'; scope: 'audio-samples-and-timing';
  continuity: 'not-assessed'; decodedSamples: number; encoderPaddingSamples: number;
};

export class OriginalAudioError extends Error {
  readonly code = 'VIDEO_AUDIO_ASSEMBLY_INVALID';
  constructor(message: string, cause?: unknown) {
    super(`成片音频拼接校验失败：${message}；已停止发布，不会自动重新生成付费镜头`, { cause });
    this.name = 'OriginalAudioError';
  }
}
const fail = (message: string): never => { throw new OriginalAudioError(message); };
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function localOperation<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof OriginalAudioError) throw error;
    throw new OriginalAudioError('本地音频处理未完成', error);
  }
}

/** Concatenate exact stereo PCM samples before the sole lossy encode. Never crossfade speech. */
export async function assembleOriginalAudio(input: {
  segments: { path: string; sampleCount: number }[]; outputPath: string; onProgress?: () => Promise<void>; mediaDuration?: MediaDurationReceipt;
}): Promise<OriginalAudioPlan> {
  const maxSamples = Math.round(ORIGINAL_AUDIO_RATE * mediaAssemblyMaxSeconds(input.mediaDuration));
  const total = input.segments.reduce((sum, segment) => sum + segment.sampleCount, 0);
  if (!input.segments.length || input.segments.length > 45 || !Number.isSafeInteger(total) || total > maxSamples ||
    input.segments.some(segment => !Number.isSafeInteger(segment.sampleCount) || segment.sampleCount < ORIGINAL_AUDIO_RATE / 2 ||
      segment.sampleCount > ORIGINAL_AUDIO_RATE * ORIGINAL_MAX_RENDERED_SEGMENT_SECONDS)) fail('音频分段计划无效');
  await input.onProgress?.();
  const output = await localOperation(() => open(input.outputPath, 'wx'));
  const segments: OriginalAudioPlan['segments'] = [];
  const digest = createHash('sha256');
  let cursor = 0;
  try {
    for (const [index, segment] of input.segments.entries()) {
      await input.onProgress?.();
      await localOperation(async () => {
        const info = await stat(segment.path);
        const expectedBytes = segment.sampleCount * BYTES_PER_SAMPLE;
        if (!info.isFile() || info.size !== expectedBytes) fail(`第 ${index + 1} 段 PCM 采样数量不符`);
        const bytes = await readFile(segment.path);
        if (bytes.length !== expectedBytes) fail(`第 ${index + 1} 段 PCM 在读取时发生变化`);
        await output.writeFile(bytes);
        digest.update(bytes);
        segments.push({ index: index + 1, startSample: cursor, sampleCount: segment.sampleCount, pcmSha256: hash(bytes) });
        cursor += segment.sampleCount;
      });
    }
  } finally { await localOperation(() => output.close()); }
  return { sampleRate: ORIGINAL_AUDIO_RATE, channels: CHANNELS, sampleCount: cursor, pcmSha256: digest.digest('hex'), segments };
}

/** Verify native AAC decoding without resampling or repairing timestamps. */
export async function verifyOriginalAudio(input: {
  path: string; plan: OriginalAudioPlan; onProgress?: () => Promise<void>; signal?: AbortSignal; mediaDuration?: MediaDurationReceipt;
}): Promise<OriginalAudioIntegrity> {
  const maxSamples = Math.round(ORIGINAL_AUDIO_RATE * mediaAssemblyMaxSeconds(input.mediaDuration));
  if (!Number.isSafeInteger(input.plan.sampleCount) || input.plan.sampleCount < 1 || input.plan.sampleCount > maxSamples) fail('音频采样计划无效');
  return withMediaTaskProgress(input.onProgress, progressSignal => localOperation(async () => {
    const signals=[input.signal,progressSignal].filter((signal):signal is AbortSignal=>signal!==undefined);
    const signal=signals.length?AbortSignal.any(signals):undefined;
    const info = await stat(input.path);
    if (!info.isFile() || info.size < 1 || info.size > 1024 * 1024 * 1024) fail('成片文件为空或超过 1GiB');
    const sourceArgs = ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', localVideoFormats];
    const metadata = JSON.parse((await mediaTool(process.env.FFPROBE_PATH || 'ffprobe', [...sourceArgs,
      '-show_entries', 'stream=codec_type,codec_name,sample_rate,channels,start_time,time_base,duration_ts', '-of', 'json', input.path], undefined, 30000, signal)).toString());
    const audio = metadata.streams?.filter((stream: { codec_type?: string }) => stream.codec_type === 'audio');
    if (audio?.length !== 1 || audio[0].codec_name !== 'aac' || audio[0].sample_rate !== '48000' || audio[0].channels !== CHANNELS) fail('音轨数量、编码或采样格式不符');
    const stream = audio[0];
    if (stream.time_base !== '1/48000' || !Number.isSafeInteger(stream.duration_ts) ||
      Math.abs(stream.duration_ts - input.plan.sampleCount) > 1 || !Number.isFinite(Number(stream.start_time)) ||
      Math.abs(Number(stream.start_time) * ORIGINAL_AUDIO_RATE) > 1) fail('音轨起点或容器时长与画面不一致');
    const output = (await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', [...sourceArgs, '-xerror', '-threads', '1', '-copyts',
      '-i', input.path, '-map', '0:a:0', '-vn', '-c:a', 'pcm_s16le', '-f', 'framehash', '-hash', 'sha256', 'pipe:1'], undefined, 180000, signal)).toString();
    const lines = output.split(/\r?\n/);
    if (!lines.includes('#tb 0: 1/48000')) fail('音频解码时间基不符');
    let decodedSamples = 0, frames = 0;
    for (const line of lines) {
      if (!line.trim() || line.startsWith('#')) continue;
      const fields = line.split(',').map(field => field.trim());
      const pts = Number(fields[2]), samples = Number(fields[3]), bytes = Number(fields[4]);
      if (fields.length !== 6 || fields[0] !== '0' || !Number.isSafeInteger(pts) || pts !== decodedSamples ||
        !Number.isSafeInteger(samples) || samples < 1 || samples > 1024 || bytes !== samples * BYTES_PER_SAMPLE ||
        !/^[a-f0-9]{64}$/.test(fields[5])) fail('音频存在采样间隙、重叠或无效解码帧');
      decodedSamples += samples;
      if (++frames > Math.ceil(maxSamples / 1024) + 1 || decodedSamples > input.plan.sampleCount + 1023) fail('音频存在累计编码填充或超长采样');
    }
    if (!frames || decodedSamples < input.plan.sampleCount) fail('音频解码采样缺失');
    return { ...input.plan, version: 'continuous-audio-v1', status: 'verified', scope: 'audio-samples-and-timing',
      continuity: 'not-assessed', decodedSamples, encoderPaddingSamples: decodedSamples - input.plan.sampleCount };
  }));
}
