import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mediaTool, localVideoFormats } from './speech-media.js';
import { mediaTimingPolicyVersion, mediaTotalTolerance, MEDIA_TIMING_REVIEW_REQUIRED, type MediaTimingPolicyVersion } from './original-media-timing-policy.js';
import { ORIGINAL_FRAME_RATE, type OriginalSegmentTiming } from './original-timing.js';
import { MAX_SUPPORTED_VIDEO_CLIP_SECONDS, MAX_DECODED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';

export const NATIVE_TIMING_POLICY = 'native-content-preserving-v1';
export const NATIVE_SAMPLE_RATE = 48000;
export const NATIVE_MAX_SHOT_ADJUSTMENT = 0.25;
export const NATIVE_MAX_AV_DIFFERENCE = 0.15;
export const NATIVE_MAX_TOTAL_ADJUSTMENT = 0.5;
const SAMPLE_BYTES = 4;
const EPSILON = 1e-6;

export type NativeFailureDetails = Record<string, string | number | boolean>;
export class OriginalNativeMediaError extends Error {
  constructor(readonly code: string, message: string, readonly details: NativeFailureDetails = {}) {
    super(message);
    this.name = 'OriginalNativeMediaError';
  }
}
export type NativeMeasurement = {
  containerSeconds: number; videoSeconds: number; videoStartSeconds: number; audioStartSeconds: number;
  decodedSamples: number; sourceFrameCount: number; sourceFrameRate: number;
};
export type NativeTimingReport = NativeMeasurement & {
  policy: typeof NATIVE_TIMING_POLICY | 'native-content-preserving-v2' | 'seedance-frame-duration-v3'; policyVersion?: 2 | 3; targetSeconds?: number; clipCount?: number; totalToleranceSeconds?: number; requestedSeconds: number; outputSeconds: number;
  timingMode: 'preserve-native' | 'strict'; adaptation: 'unchanged' | 'padded';
  adjustmentSeconds: number; cumulativeAdjustmentSeconds: number;
  leadingAudioSamples: number; trailingAudioSamples: number;
  leadingVideoSeconds: number; trailingVideoSeconds: number; sourcePcmSha256?: string;
};

/** Input tolerance never weakens the exact frame/sample contract of the encoded output. */
export function planNativeTiming(input: {
  measurement: NativeMeasurement; requestedSeconds: number; startFrame: number; shotIndex: number;
  cumulativeAdjustmentSeconds: number; exact?: boolean; mediaTimingPolicyVersion?: MediaTimingPolicyVersion; totalRequestedSeconds?: number; clipCount?: number;
}): { timing: OriginalSegmentTiming; report: NativeTimingReport } {
  const m = input.measurement;
  const version = mediaTimingPolicyVersion(input.mediaTimingPolicyVersion);
  const policy = version === 3 ? 'seedance-frame-duration-v3' : version === 2 ? 'native-content-preserving-v2' : NATIVE_TIMING_POLICY;
  const totalTolerance = version >= 2 ? mediaTotalTolerance(input.totalRequestedSeconds!, version, input.clipCount) : NATIVE_MAX_TOTAL_ADJUSTMENT;
  const shotTolerance = version === 3 ? 1 : NATIVE_MAX_SHOT_ADJUSTMENT;
  const details: NativeFailureDetails = { timingPolicy: policy, ...(version >= 2 ? { policyVersion: version, targetSeconds: input.totalRequestedSeconds!, totalToleranceSeconds: totalTolerance } : {}), shotIndex: input.shotIndex,
    timingMode: input.exact ? 'strict' : 'preserve-native',
    requestedSeconds: input.requestedSeconds, ...m, decodedAudioSeconds: m.decodedSamples / NATIVE_SAMPLE_RATE,
    cumulativeAdjustmentSeconds: input.cumulativeAdjustmentSeconds };
  const fail = (code: string, reason: string): never => {
    if (code === MEDIA_TIMING_REVIEW_REQUIRED) details.reviewRequired = true;
    throw new OriginalNativeMediaError(code, '镜头 ' + input.shotIndex + '：' + reason + '；原镜头已保留，不会自动重新付费生成', details);
  };
  if (!Number.isSafeInteger(input.startFrame) || input.startFrame < 0 || !Number.isSafeInteger(input.shotIndex) || input.shotIndex < 1 ||
    Object.values(m).some(value => !Number.isFinite(value)) || m.containerSeconds <= 0 || m.containerSeconds > MAX_DECODED_VIDEO_CLIP_SECONDS ||
    m.videoSeconds <= 0 || m.videoSeconds > MAX_DECODED_VIDEO_CLIP_SECONDS || !Number.isSafeInteger(m.decodedSamples) || m.decodedSamples <= 0 ||
    m.decodedSamples > NATIVE_SAMPLE_RATE * MAX_DECODED_VIDEO_CLIP_SECONDS || !Number.isSafeInteger(m.sourceFrameCount) || m.sourceFrameCount < 1 ||
    m.sourceFrameRate < 1 || m.sourceFrameRate > 120 || Math.abs(m.videoStartSeconds) > 0.05 + EPSILON ||
    Math.abs(m.audioStartSeconds) > 0.05 + EPSILON || !Number.isFinite(input.requestedSeconds) || input.requestedSeconds < 0.5 ||
    input.requestedSeconds > MAX_SUPPORTED_VIDEO_CLIP_SECONDS || !Number.isFinite(input.cumulativeAdjustmentSeconds) || input.cumulativeAdjustmentSeconds < 0) {
    fail('ORIGINAL_NATIVE_TIMESTAMPS_INVALID', '原生音画时间参数无效或起点偏移过大');
  }
  const origin = Math.min(m.videoStartSeconds, m.audioStartSeconds);
  const leadingVideoSeconds = m.videoStartSeconds - origin;
  const leadingAudioSamples = Math.round((m.audioStartSeconds - origin) * NATIVE_SAMPLE_RATE);
  const audioEnd = (leadingAudioSamples + m.decodedSamples) / NATIVE_SAMPLE_RATE;
  const videoEnd = leadingVideoSeconds + m.videoSeconds;
  details.avDifferenceSeconds = Math.abs(videoEnd - audioEnd);
  if (Math.abs(videoEnd - audioEnd) > NATIVE_MAX_AV_DIFFERENCE + EPSILON) {
    fail('ORIGINAL_NATIVE_AV_OUT_OF_SYNC', '原生音画端点差 ' + Math.abs(videoEnd - audioEnd).toFixed(3) + ' 秒，超出自动适配范围');
  }
  if ([videoEnd, audioEnd].some(duration => version === 3
    ? duration < input.requestedSeconds - NATIVE_MAX_AV_DIFFERENCE - EPSILON || duration >= input.requestedSeconds + 1
    : Math.abs(duration - input.requestedSeconds) > shotTolerance + EPSILON)) {
    fail(version >= 2 ? MEDIA_TIMING_REVIEW_REQUIRED : 'ORIGINAL_NATIVE_DURATION_MISMATCH', '请求 ' + input.requestedSeconds + ' 秒，画面 ' + videoEnd.toFixed(6) + ' 秒，原声 ' + audioEnd.toFixed(6) + ' 秒，超出自动适配范围');
  }
  const frames = Math.ceil(Math.max(input.requestedSeconds, videoEnd, audioEnd) * ORIGINAL_FRAME_RATE - 1e-9);
  const outputSeconds = frames / ORIGINAL_FRAME_RATE;
  const adjustmentSeconds = outputSeconds - input.requestedSeconds;
  const cumulativeAdjustmentSeconds = input.cumulativeAdjustmentSeconds + adjustmentSeconds;
  Object.assign(details, { outputSeconds, adjustmentSeconds, cumulativeAdjustmentSeconds });
  if (input.exact && adjustmentSeconds > EPSILON) fail('ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT', '精确时长要求与保留完整原声冲突，请核对原镜头');
  if (adjustmentSeconds > shotTolerance + EPSILON || cumulativeAdjustmentSeconds > totalTolerance + EPSILON ||
    input.startFrame / ORIGINAL_FRAME_RATE + outputSeconds > (version >= 2 ? input.totalRequestedSeconds! + (input.exact ? 0 : totalTolerance) : 180) + EPSILON) {
    fail(version >= 2 ? MEDIA_TIMING_REVIEW_REQUIRED : 'ORIGINAL_NATIVE_ADJUSTMENT_LIMIT', '音画补齐或成片累计延长超过安全上限');
  }
  const outputStartSeconds = input.startFrame / ORIGINAL_FRAME_RATE;
  const timing: OriginalSegmentTiming = {
    outputStartSeconds, outputEndSeconds: (input.startFrame + frames) / ORIGINAL_FRAME_RATE,
    frameTiming: { version: 'frame-grid-v1', frameRate: ORIGINAL_FRAME_RATE, startFrame: input.startFrame,
      endFrame: input.startFrame + frames, requestedDurationSeconds: input.requestedSeconds, quantizationSeconds: adjustmentSeconds },
    speechTiming: { method: 'model-native-asr', sourceDurationSeconds: m.decodedSamples / NATIVE_SAMPLE_RATE, tempo: 1,
      outputStartSeconds: outputStartSeconds + leadingAudioSamples / NATIVE_SAMPLE_RATE,
      outputEndSeconds: outputStartSeconds + audioEnd, trailingPaddingSeconds: outputSeconds - audioEnd },
  };
  const report: NativeTimingReport = { ...m, policy, ...(version >= 2 ? { policyVersion: version as 2 | 3, targetSeconds: input.totalRequestedSeconds!, totalToleranceSeconds: totalTolerance, ...(version === 3 ? { clipCount: input.clipCount } : {}) } : {}), timingMode: input.exact ? 'strict' : 'preserve-native',
    adaptation: adjustmentSeconds > EPSILON || outputSeconds - videoEnd > EPSILON || outputSeconds - audioEnd > EPSILON ? 'padded' : 'unchanged', requestedSeconds: input.requestedSeconds,
    outputSeconds, adjustmentSeconds, cumulativeAdjustmentSeconds, leadingAudioSamples,
    trailingAudioSamples: frames * (NATIVE_SAMPLE_RATE / ORIGINAL_FRAME_RATE) - leadingAudioSamples - m.decodedSamples,
    leadingVideoSeconds, trailingVideoSeconds: Math.max(0, outputSeconds - videoEnd) };
  return { timing, report };
}

/** Decode once to bounded PCM; no duration metadata is allowed to truncate the source audio. */
export async function inspectNativeScene(input: { path: string; pcmPath: string; shotIndex: number; signal?: AbortSignal }) {
  const signal = input.signal;
  signal?.throwIfAborted();
  const fail = (code: string, reason: string): never => {
    throw new OriginalNativeMediaError(code, '镜头 ' + input.shotIndex + '：' + reason + '；已保留原镜头，不会自动重新付费生成',
      { shotIndex: input.shotIndex, timingPolicy: NATIVE_TIMING_POLICY });
  };
  try {
    const source = ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', localVideoFormats];
    const metadata = JSON.parse((await mediaTool(process.env.FFPROBE_PATH || 'ffprobe', [...source,
      '-show_streams', '-show_format', '-of', 'json', input.path], undefined, 30000, signal)).toString());
    const videos = metadata.streams?.filter((s: { codec_type: string }) => s.codec_type === 'video') ?? [];
    const audios = metadata.streams?.filter((s: { codec_type: string }) => s.codec_type === 'audio') ?? [];
    if (audios.length === 0) fail('ORIGINAL_NATIVE_AUDIO_MISSING', '模型返回的视频没有原生音轨，不会改用独立配音');
    if (videos.length !== 1 || audios.length !== 1 || !videos[0].width || !videos[0].height ||
      videos[0].width > 4096 || videos[0].height > 4096) fail('ORIGINAL_NATIVE_MEDIA_INVALID', '音画轨道数量或画面尺寸无效');
    const video = videos[0], audio = audios[0];
    const rate = String(video.avg_frame_rate).split('/').map(Number);
    const frameRate = rate[0] / rate[1];
    if (!Number.isFinite(frameRate) || frameRate < 1 || frameRate > 120 ||
      !Number.isFinite(Number(metadata.format?.duration)) || Number(metadata.format.duration) > MAX_DECODED_VIDEO_CLIP_SECONDS) {
      fail('ORIGINAL_NATIVE_TIMESTAMPS_INVALID', '画面帧率或容器时长无效');
    }
    const probe = JSON.parse((await mediaTool(process.env.FFPROBE_PATH || 'ffprobe', [...source,
      '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time,duration_time,pkt_duration_time',
      '-of', 'json', input.path], undefined, 60000, signal)).toString());
    const frames = probe.frames as { best_effort_timestamp_time?: string; duration_time?: string; pkt_duration_time?: string }[];
    if (!Array.isArray(frames) || !frames.length || frames.length > Math.ceil(MAX_DECODED_VIDEO_CLIP_SECONDS * 120)) fail('ORIGINAL_NATIVE_TIMESTAMPS_INVALID', '缺少有效画面帧');
    const timestamps = frames.map(frame => Number(frame.best_effort_timestamp_time));
    if (timestamps.some((pts, index) => !Number.isFinite(pts) || index > 0 &&
      (pts <= timestamps[index - 1] || pts - timestamps[index - 1] > Math.max(0.15, 2 / frameRate)))) {
      fail('ORIGINAL_NATIVE_TIMESTAMPS_INVALID', '画面时间戳存在间隙、倒退或重复');
    }
    const last = frames.at(-1)!;
    const lastDuration = Number(last.duration_time ?? last.pkt_duration_time ?? 1 / frameRate);
    if (!Number.isFinite(lastDuration) || lastDuration <= 0 || lastDuration > Math.max(0.15, 2 / frameRate)) {
      fail('ORIGINAL_NATIVE_TIMESTAMPS_INVALID', '画面尾帧时长无效');
    }
    const audioProbe = JSON.parse((await mediaTool(process.env.FFPROBE_PATH || 'ffprobe', [...source,
      '-select_streams', 'a:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time,nb_samples',
      '-of', 'json', input.path], undefined, 60000, signal)).toString());
    const audioFrames = audioProbe.frames as { best_effort_timestamp_time?: string; nb_samples?: number }[];
    const sourceSampleRate = Number(audio.sample_rate);
    if (!Number.isSafeInteger(sourceSampleRate) || sourceSampleRate < 8000 || sourceSampleRate > 192000 ||
      !Array.isArray(audioFrames) || !audioFrames.length || audioFrames.length > 10000) {
      fail('ORIGINAL_NATIVE_AUDIO_INVALID', '原声音轨采样率或解码帧无效');
    }
    let sourceSamples = 0;
    const audioStartSeconds = Number(audioFrames[0].best_effort_timestamp_time);
    for (const frame of audioFrames) {
      const pts = Number(frame.best_effort_timestamp_time);
      if (!Number.isFinite(pts) || !Number.isSafeInteger(frame.nb_samples) || Number(frame.nb_samples) <= 0 ||
        Math.abs(pts - audioStartSeconds - sourceSamples / sourceSampleRate) > 2 / sourceSampleRate + EPSILON) {
        fail('ORIGINAL_NATIVE_TIMESTAMPS_INVALID', '原声音轨存在采样间隙、重叠或时间戳异常');
      }
      sourceSamples += Number(frame.nb_samples);
      if(sourceSamples > sourceSampleRate * MAX_DECODED_VIDEO_CLIP_SECONDS)fail('ORIGINAL_NATIVE_AUDIO_INVALID', '原声音轨超过本地处理时长上限');
    }
    await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', [...source, '-xerror', '-y', '-i', input.path,
      '-map', '0:a:0', '-vn', '-c:a', 'pcm_s16le', '-ar', String(NATIVE_SAMPLE_RATE), '-ac', '2', '-f', 's16le', input.pcmPath], undefined, 60000, signal);
    const info = await stat(input.pcmPath);
    if (!info.size || info.size % SAMPLE_BYTES !== 0 || info.size > NATIVE_SAMPLE_RATE * MAX_DECODED_VIDEO_CLIP_SECONDS * SAMPLE_BYTES) {
      fail('ORIGINAL_NATIVE_AUDIO_INVALID', '原声音频解码采样无效或超出范围');
    }
    const pcm = await readFile(input.pcmPath);
    if (Math.abs(pcm.length / SAMPLE_BYTES / NATIVE_SAMPLE_RATE - sourceSamples / sourceSampleRate) > 0.002) {
      fail('ORIGINAL_NATIVE_AUDIO_INVALID', '原声解码采样数量与源音轨不一致');
    }
    const measurement: NativeMeasurement = { containerSeconds: Number(metadata.format.duration), videoSeconds: timestamps.at(-1)! - timestamps[0] + lastDuration,
      videoStartSeconds: timestamps[0], audioStartSeconds, decodedSamples: pcm.length / SAMPLE_BYTES,
      sourceFrameCount: frames.length, sourceFrameRate: frameRate };
    return { measurement, pcm, sourcePcmSha256: createHash('sha256').update(pcm).digest('hex') };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof OriginalNativeMediaError) throw error;
    return fail('ORIGINAL_NATIVE_MEDIA_INVALID', '原生音画本地解码或检测失败，请核对原文件');
  }
}

/** Recovery validates all cached native clips before allowing any new paid submission. */
export async function inspectNativeBytes(bytes: Buffer, shotIndex: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), 'longdao-native-preflight-'));
  try {
    const path = join(directory, 'scene.mp4');
    await writeFile(path, bytes);
    const { measurement } = await inspectNativeScene({ path, pcmPath: join(directory, 'source.pcm'), shotIndex, signal });
    return measurement;
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export function padNativePcm(pcm: Buffer, report: NativeTimingReport) {
  if (pcm.length !== report.decodedSamples * SAMPLE_BYTES || !Number.isSafeInteger(report.leadingAudioSamples) ||
    !Number.isSafeInteger(report.trailingAudioSamples) || report.leadingAudioSamples < 0 || report.trailingAudioSamples < 0 ||
    report.leadingAudioSamples > NATIVE_SAMPLE_RATE * 0.1 || report.trailingAudioSamples > NATIVE_SAMPLE_RATE * 0.5) {
    throw new OriginalNativeMediaError('ORIGINAL_NATIVE_AUDIO_INVALID', '原声音频补齐计划无效，已停止合成');
  }
  return Buffer.concat([Buffer.alloc(report.leadingAudioSamples * SAMPLE_BYTES), pcm, Buffer.alloc(report.trailingAudioSamples * SAMPLE_BYTES)]);
}

