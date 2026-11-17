import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_VIDEO_BYTES } from './video-ingest.js';

export type VideoFrame = { timestampSeconds: number; buffer: Buffer };
const localInputFormats = 'mov,matroska,webm,avi,mpegts,mpeg,m4v,flv,ogg';
const maxVideoPixels = 4096 * 4096;

function run(binary: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    let output = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('视频抽帧超时，请检查源视频文件')); }, timeoutMs);
    child.stdout.on('data', chunk => { output = (output + chunk.toString()).slice(-100_000); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
    child.on('error', () => { clearTimeout(timer); reject(new Error('视频抽帧需要可用的 FFmpeg 和 FFprobe')); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(new Error(`原视频无法解码或抽帧：${stderr.slice(-500)}`));
    });
  });
}

/** Decode local bytes only. Never let FFmpeg follow network URLs or playlists. */
export async function extractVideoFrames(buffer: Buffer, adaptive = false) {
  if (!buffer.length || buffer.length > MAX_VIDEO_BYTES) throw new Error('原视频为空或超过 250MB');
  const directory = await mkdtemp(join(tmpdir(), 'longdao-vision-'));
  try {
    const input = join(directory, 'source.bin');
    await writeFile(input, buffer);
    const probe = JSON.parse(await run(process.env.FFPROBE_PATH?.trim() || 'ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', localInputFormats, '-show_streams', '-show_format', '-of', 'json', input,
    ], 30_000));
    const track = probe.streams?.find((stream: { codec_type: string }) => stream.codec_type === 'video');
    const durationSeconds = Number(probe.format?.duration ?? track?.duration);
    if (!track || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 600 ||
      !track.width || !track.height || track.width > 4096 || track.height > 4096) {
      throw new Error('原视频没有有效画面，或超过 10 分钟/4096 分辨率限制');
    }
    const frames: VideoFrame[] = [];
    const ratios = adaptive ? Array.from({length: Math.min(16, Math.max(8, Math.ceil(durationSeconds / 4)))}, (_, i) => i) : [];
    const sampleRatios = adaptive ? ratios.map((_, i) => 0.01 + 0.98 * i / (ratios.length - 1)) : [0.02, 0.33, 0.66, 0.9];
    for (const ratio of sampleRatios) {
      const timestampSeconds = Number((Math.max(0, durationSeconds - 0.1) * ratio).toFixed(3));
      const output = join(directory, `frame-${frames.length}.jpg`);
      await run(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', [
        '-v', 'error', '-y', '-threads', '1', '-filter_threads', '1', '-protocol_whitelist', 'file,pipe',
        '-format_whitelist', localInputFormats, '-max_pixels', String(maxVideoPixels), '-ss', String(timestampSeconds), '-i', input,
        '-map', '0:v:0', '-frames:v', '1', '-vf', "scale=w='min(960,iw)':h='min(960,ih)':force_original_aspect_ratio=decrease",
        '-threads', '1', '-q:v', '3', output,
      ], 30_000);
      const size = (await stat(output)).size;
      if (!size || size > 2 * 1024 * 1024) throw new Error('视频关键帧为空或超过大小限制');
      frames.push({ timestampSeconds, buffer: await readFile(output) });
    }
    return { frames, durationSeconds, width: Number(track.width), height: Number(track.height), hasAudioTrack: probe.streams.some((stream: {codec_type: string}) => stream.codec_type === 'audio') };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
