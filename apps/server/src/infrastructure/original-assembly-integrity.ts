import { stat } from 'node:fs/promises';
import { mediaTool, localVideoFormats } from './speech-media.js';
import { withMediaTaskProgress } from './media-task-progress.js';
import { ORIGINAL_MAX_RENDERED_SEGMENT_SECONDS } from './original-timing.js';

import { mediaAssemblyMaxSeconds, type MediaDurationReceipt } from './original-media-timing-policy.js';

const FPS = 24;
const CLOCK_TOLERANCE = 0.002;
type DecodedFrame = { timestampSeconds: number; sha256: string };
type DecodedVideo = { width: number; height: number; frames: DecodedFrame[] };
type FrameEndpoint = { frameIndex: number; timestampSeconds: number; pixelSha256: string };
export type OriginalAssemblyIntegrity = {
  version: 'decoded-assembly-v1';
  status: 'verified';
  scope: 'rendered-video-frames-and-timing';
  continuity: 'not-assessed';
  frameRate: 24;
  frameCount: number;
  videoStartSeconds: number;
  videoDurationSeconds: number;
  plannedDurationSeconds: number;
  timelineQuantizationSeconds: number;
  segments: { index: number; frameCount: number; first: FrameEndpoint; last: FrameEndpoint }[];
  joins: { beforeSegment: number; afterSegment: number; previous: FrameEndpoint; next: FrameEndpoint; intervalSeconds: number }[];
};

export class OriginalAssemblyError extends Error {
  readonly code = 'VIDEO_ASSEMBLY_INVALID';
  constructor(message: string, cause?: unknown) {
    super(`成片逐帧拼接校验失败：${message}；已停止发布，不会自动重新生成付费镜头`, { cause });
    this.name = 'OriginalAssemblyError';
  }
}

const fail = (message: string): never => { throw new OriginalAssemblyError(message); };
const rounded = (value: number) => Number(value.toFixed(6));

async function decodeRenderedFrames(path: string, signal?: AbortSignal, maxSeconds = 180): Promise<DecodedVideo> {
  try {
    return await decodeLocalVideo(path, signal, maxSeconds);
  } catch (error) {
    if (error instanceof OriginalAssemblyError) throw error;
    throw new OriginalAssemblyError('本地解码或校验过程未完成', error);
  }
}

async function decodeLocalVideo(path: string, signal?: AbortSignal, maxSeconds = 180): Promise<DecodedVideo> {
  const file = await stat(path);
  if (!file.isFile() || file.size < 1 || file.size > 1024 * 1024 * 1024) fail('本地视频为空或超过 1GiB');
  // Hash decoded pixels with original presentation timestamps, not compressed packets or a CFR resample.
  const output = (await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-v', 'error', '-xerror', '-threads', '1', '-filter_threads', '1',
    '-protocol_whitelist', 'file,pipe', '-format_whitelist', localVideoFormats,
    '-max_pixels', String(4096 * 4096), '-copyts', '-i', path, '-map', '0:v:0', '-an',
    '-c:v', 'rawvideo', '-pix_fmt', 'yuv420p', '-threads', '1', '-fps_mode', 'passthrough',
    '-enc_time_base', '1:1000000', '-f', 'framehash', '-hash', 'sha256', 'pipe:1',
  ], undefined, 180_000, signal)).toString('utf8');
  const lines = output.split(/\r?\n/);
  if (!lines.includes('#tb 0: 1/1000000')) fail('解码时间基不符合要求');
  const dimensions = lines.find(line => line.startsWith('#dimensions 0: '))?.match(/: (\d+)x(\d+)$/);
  if (!dimensions) return fail('缺少解码尺寸');
  const width = Number(dimensions[1]), height = Number(dimensions[2]);
  if (width < 1 || height < 1 || width > 4096 || height > 4096) fail('解码尺寸超出限制');
  const frames = lines.filter(line => line.trim() && !line.startsWith('#')).map(line => {
    const fields = line.split(',').map(field => field.trim());
    const timestampSeconds = Number(fields[2]) / 1_000_000;
    if (fields.length !== 6 || fields[0] !== '0' || !fields[2] || !Number.isFinite(timestampSeconds) ||
      !/^[a-f0-9]{64}$/.test(fields[5])) fail('解码帧指纹或时间戳无效');
    return { timestampSeconds, sha256: fields[5] };
  });
  if (!frames.length || frames.length > Math.ceil(FPS * maxSeconds) + 45) fail('解码帧数超出限制');
  for (let index = 1; index < frames.length; index++) {
    const interval = frames[index].timestampSeconds - frames[index - 1].timestampSeconds;
    if (Math.abs(interval - 1 / FPS) > CLOCK_TOLERANCE) fail('存在重复时间戳、帧间隙或非 24fps 画面');
  }
  return { width, height, frames };
}

/** Verifies the final encoded segments survive stream-copy concatenation, not semantic continuity. */
export async function verifyOriginalAssembly(input: {
  segments: { path: string; durationSeconds: number }[];
  outputPath: string;
  mediaDuration?: MediaDurationReceipt;
  width: number;
  height: number;
  onProgress?: () => Promise<void>;
}): Promise<OriginalAssemblyIntegrity> {
  const maxSeconds = mediaAssemblyMaxSeconds(input.mediaDuration);
  const total = input.segments.reduce((sum, item) => sum + item.durationSeconds, 0);
  if (!input.segments.length || input.segments.length > 45 || !Number.isFinite(total) || total > maxSeconds + 1e-6 ||
    input.segments.some(item => !Number.isFinite(item.durationSeconds) || item.durationSeconds < 0.5 || item.durationSeconds > ORIGINAL_MAX_RENDERED_SEGMENT_SECONDS)) {
    fail('分段数量或目标时长无效');
  }
  const expected: DecodedVideo[] = [];
  for (const [index, segment] of input.segments.entries()) {
    const decoded = await withMediaTaskProgress(input.onProgress, signal => decodeRenderedFrames(segment.path, signal, maxSeconds));
    if (decoded.width !== input.width || decoded.height !== input.height) fail(`第 ${index + 1} 段画面尺寸不一致`);
    const requestedFrames = segment.durationSeconds * FPS;
    const frameTolerance = Number.isInteger(requestedFrames) ? 0 : 1;
    if (Math.abs(decoded.frames.length - requestedFrames) > frameTolerance + 0.000001) fail(`第 ${index + 1} 段解码时长不符`);
    if (Math.abs(decoded.frames[0].timestampSeconds) > CLOCK_TOLERANCE) fail(`第 ${index + 1} 段视频起点偏移`);
    expected.push(decoded);
  }
  const actual = await withMediaTaskProgress(input.onProgress, signal => decodeRenderedFrames(input.outputPath, signal, maxSeconds));
  if (actual.width !== input.width || actual.height !== input.height) fail('成片画面尺寸不一致');
  const count = expected.reduce((sum, item) => sum + item.frames.length, 0);
  if (actual.frames.length !== count) fail('拼接前后帧数不一致，可能存在漏帧或重复帧');
  const start = actual.frames[0].timestampSeconds;
  // MP4/AAC can shift the first video PTS by one codec priming interval.
  if (start < -CLOCK_TOLERANCE || start > 0.05) fail('成片视频起点偏移过大');
  let cursor = 0;
  const segments: OriginalAssemblyIntegrity['segments'] = [];
  const endpoint = (frameIndex: number): FrameEndpoint => ({ frameIndex,
    timestampSeconds: rounded(actual.frames[frameIndex].timestampSeconds - start), pixelSha256: actual.frames[frameIndex].sha256 });
  for (const [index, segment] of expected.entries()) {
    const firstIndex = cursor;
    for (const frame of segment.frames) {
      if (actual.frames[cursor].sha256 !== frame.sha256) fail(`第 ${index + 1} 段画面内容或顺序发生变化`);
      if (Math.abs(actual.frames[cursor].timestampSeconds - start - cursor / FPS) > CLOCK_TOLERANCE) fail('成片时间线存在累计漂移');
      cursor++;
    }
    segments.push({ index: index + 1, frameCount: segment.frames.length, first: endpoint(firstIndex), last: endpoint(cursor - 1) });
  }
  const joins = segments.slice(1).map((segment, index) => ({ beforeSegment: index + 1, afterSegment: index + 2,
    previous: segments[index].last, next: segment.first,
    intervalSeconds: rounded(segment.first.timestampSeconds - segments[index].last.timestampSeconds) }));
  return { version: 'decoded-assembly-v1', status: 'verified', scope: 'rendered-video-frames-and-timing', continuity: 'not-assessed',
    frameRate: FPS, frameCount: count, videoStartSeconds: rounded(start), videoDurationSeconds: rounded(count / FPS),
    plannedDurationSeconds: rounded(total), timelineQuantizationSeconds: rounded(count / FPS - total), segments, joins };
}
