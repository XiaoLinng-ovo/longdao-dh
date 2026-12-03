import { mediaTimingPolicyVersion, type MediaTimingPolicyVersion } from './original-media-timing-policy.js';
import { MAX_SUPPORTED_VIDEO_CLIP_SECONDS, MAX_DECODED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mediaTool, localVideoFormats } from './speech-media.js';
import { verifyOriginalScene } from './original-renderer.js';

export type OriginalBoundaryFrame = { frameIndex: number; timestampSeconds: number; pngSha256: string };
export type OriginalBoundaryManifest = {
  version: 'decoded-endpoints-v1';
  sourceSha256: string;
  durationSeconds: number;
  frameCount: number;
  width: number;
  height: number;
  first: OriginalBoundaryFrame;
  last: OriginalBoundaryFrame;
};

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isDimension = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0 && Number(value) <= 4096;

function boundaryError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

/** Verify cached bytes before reuse. A changed asset must never cause a new paid submission. */
export function assertOriginalBoundarySource(bytes: Buffer, value: unknown, timingVersion?: MediaTimingPolicyVersion): asserts value is OriginalBoundaryManifest {
  mediaTimingPolicyVersion(timingVersion);
  const validFrame = (frame: unknown): frame is OriginalBoundaryFrame => isRecord(frame) &&
    Number.isInteger(frame.frameIndex) && Number(frame.frameIndex) >= 0 &&
    typeof frame.timestampSeconds === 'number' && Number.isFinite(frame.timestampSeconds) && frame.timestampSeconds >= 0 && isHash(frame.pngSha256);
  if (!isRecord(value) || value.version !== 'decoded-endpoints-v1' || !isHash(value.sourceSha256) ||
    typeof value.durationSeconds !== 'number' || !Number.isFinite(value.durationSeconds) || value.durationSeconds <= 0 || value.durationSeconds > MAX_DECODED_VIDEO_CLIP_SECONDS ||
    !Number.isInteger(value.frameCount) || Number(value.frameCount) < 1 || Number(value.frameCount) > 20_000 ||
    !isDimension(value.width) || !isDimension(value.height) || !validFrame(value.first) || !validFrame(value.last) ||
    value.first.frameIndex !== 0 || value.first.timestampSeconds !== 0 || value.last.frameIndex !== Number(value.frameCount) - 1 ||
    value.last.timestampSeconds > value.durationSeconds + 0.5 ||
    (value.frameCount === 1 && (value.last.timestampSeconds !== 0 || value.last.pngSha256 !== value.first.pngSha256))) {
    throw boundaryError('VIDEO_SHOT_BOUNDARY_INVALID', '镜头首尾帧记录无效，已停止复用；不会自动重新生成付费镜头');
  }
  if (digest(bytes) !== value.sourceSha256) {
    throw boundaryError('VIDEO_SHOT_CONTENT_CHANGED', '已生成镜头的文件内容发生变化，已停止复用；请核对原素材，不会自动重新生成付费镜头');
  }
}

function pngDimensions(bytes: Buffer) {
  if (bytes.length < 24 || bytes.length > 10 * 1024 * 1024 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error('镜头首尾帧不是有效 PNG 或超过 10MiB');
  }
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!isDimension(width) || !isDimension(height)) throw new Error('镜头首尾帧尺寸超出限制');
  return { width, height };
}

/** Select decoded frame indices, not a near-end seek or a percentage sample. */
export async function extractOriginalBoundaryFrames(bytes: Buffer, expectedSeconds: number, signal?: AbortSignal, timingVersion?: MediaTimingPolicyVersion) {
  signal?.throwIfAborted();
  if (!bytes.length || bytes.length > 100 * 1024 * 1024) throw new Error('AI镜头为空或超过 100MiB');
  if (!Number.isInteger(expectedSeconds) || expectedSeconds < 1 || expectedSeconds > MAX_SUPPORTED_VIDEO_CLIP_SECONDS) throw new Error('AI镜头时长超出支持的模型范围');
  const directory = await mkdtemp(join(tmpdir(), 'longdao-boundaries-'));
  try {
    signal?.throwIfAborted();
    const path = join(directory, 'scene.mp4');
    await writeFile(path, bytes);
    const media = await verifyOriginalScene(path, expectedSeconds, signal, timingVersion);
    const probe = JSON.parse((await mediaTool(process.env.FFPROBE_PATH || 'ffprobe', [
      '-v', 'error', '-threads', '1', '-protocol_whitelist', 'file,pipe', '-format_whitelist', localVideoFormats,
      '-max_pixels', String(4096 * 4096),
      '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time,width,height', '-of', 'json', path,
    ], directory, 60_000, signal)).toString());
    const frames: unknown = probe.frames;
    if (!Array.isArray(frames) || !frames.length || frames.length > 20_000) throw new Error('AI镜头没有可解码帧或帧数超出限制');
    let previousTimestamp = -Infinity;
    const timestamps = frames.map(frame => {
      const timestamp = Number(frame.best_effort_timestamp_time);
      if (!Number.isFinite(timestamp) || timestamp < previousTimestamp || !isDimension(frame.width) || !isDimension(frame.height)) {
        throw new Error('AI镜头帧时间戳或尺寸无效，无法确认真实首尾帧');
      }
      previousTimestamp = timestamp;
      return timestamp;
    });
    const lastIndex = frames.length - 1;
    await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-v', 'error', '-xerror', '-y', '-threads', '1', '-filter_threads', '1',
      '-protocol_whitelist', 'file,pipe', '-format_whitelist', localVideoFormats, '-max_pixels', String(4096 * 4096), '-i', path,
      '-map', '0:v:0', '-an', '-vf', `select=eq(n\\,0)+eq(n\\,${lastIndex})`, '-fps_mode', 'passthrough',
      '-frames:v', lastIndex === 0 ? '1' : '2', '-c:v', 'png', '-pix_fmt', 'rgb24', '-threads', '1', 'endpoint-%d.png',
    ], directory, 60_000, signal);
    const firstFrame = await readFile(join(directory, 'endpoint-1.png'));
    const lastFrame = lastIndex === 0 ? firstFrame : await readFile(join(directory, 'endpoint-2.png'));
    signal?.throwIfAborted();
    const dimensions = pngDimensions(firstFrame), lastDimensions = pngDimensions(lastFrame);
    if (dimensions.width !== lastDimensions.width || dimensions.height !== lastDimensions.height) throw new Error('镜头首尾帧尺寸不一致');
    const manifest: OriginalBoundaryManifest = {
      version: 'decoded-endpoints-v1', sourceSha256: digest(bytes), durationSeconds: media.duration, frameCount: frames.length, ...dimensions,
      first: { frameIndex: 0, timestampSeconds: 0, pngSha256: digest(firstFrame) },
      last: { frameIndex: lastIndex, timestampSeconds: Number((timestamps[lastIndex] - timestamps[0]).toFixed(6)), pngSha256: digest(lastFrame) },
    };
    assertOriginalBoundarySource(bytes, manifest, timingVersion);
    return { manifest, firstFrame, lastFrame };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
