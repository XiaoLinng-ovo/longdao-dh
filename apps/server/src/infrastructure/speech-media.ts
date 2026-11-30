import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSync } from 'subtitle';

export const localVideoFormats = 'mov,matroska,webm,avi,mpegts,mpeg,m4v,flv,ogg';

export function mediaTool(binary: string, args: string[], cwd?: string, timeoutMs = 120_000, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const child = spawn(binary, args, { cwd, windowsHide: true });
    const chunks: Buffer[] = []; let size = 0, stderr = '', failed = false, failure: unknown;
    const stop = (error: unknown) => {
      if (failed) return;
      failed = true; failure = error; child.kill('SIGKILL');
    };
    const abort = () => stop(signal!.reason);
    const timer = setTimeout(() => stop(new Error('音视频处理超时')), timeoutMs);
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 8 * 1024 * 1024) stop(new Error('音视频处理输出过大')); else chunks.push(chunk); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
    child.on('error', () => { cleanup(); reject(failed ? failure : new Error('音视频处理需要 FFmpeg 和 FFprobe')); });
    child.on('close', code => { cleanup(); if (failed) reject(failure); else if (code !== 0) reject(new Error(`音视频处理失败：${stderr.slice(-600)}`)); else resolve(Buffer.concat(chunks)); });
  });
}

export async function inspectMedia(path: string, video = false, signal?: AbortSignal) {
  const result = JSON.parse((await mediaTool(process.env.FFPROBE_PATH || 'ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file,pipe', ...(video ? ['-format_whitelist', localVideoFormats] : []),
    '-show_streams', '-show_format', '-of', 'json', path,
  ], undefined, 30_000, signal)).toString());
  const duration = Number(result.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 601) throw new Error('音视频时长无效或超过 10 分钟');
  if (!Array.isArray(result.streams) || !result.streams.length) throw new Error('音视频没有可解码轨道');
  return { duration, streams: result.streams as { index: number; codec_type: string; codec_name?: string; tags?: { language?: string }; width?: number; height?: number;sample_rate?:string;channels?:number }[] };
}

export async function extractSubtitleTrack(bytes: Buffer) {
  const directory = await mkdtemp(join(tmpdir(), 'longdao-subtitles-'));
  try {
    const source = join(directory, 'source.bin');
    await writeFile(source, bytes);
    const media = await inspectMedia(source, true);
    const tracks = media.streams.filter(s => s.codec_type === 'subtitle' && ['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'].includes(s.codec_name ?? ''));
    const isChinese = (language = '') => /^(?:zh|zho|chi)(?:[-_]|$)/i.test(language);
    tracks.sort((a, b) => Number(isChinese(b.tags?.language)) - Number(isChinese(a.tags?.language)));
    for (const track of tracks) {
      try {
        const result = await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-protocol_whitelist', 'file,pipe',
          '-format_whitelist', localVideoFormats, '-i', source, '-map', `0:${track.index}`, '-f', 'srt', 'pipe:1']);
        const segments = parseSync(result.toString('utf8')).flatMap(node => {
          if (node.type !== 'cue') return [];
          const { start, end, text } = node.data;
          if (start < 0 || end <= start || start / 1000 >= media.duration || end / 1000 > media.duration + 0.25 || !text.trim()) return [];
          return [{ start: start / 1000, end: Math.min(end / 1000, media.duration), text: text.trim().slice(0, 2000), confidence: 1 }];
        });
        if (segments.length && segments.length <= 1200) return { model: 'embedded-subtitle-track', source: 'track' as const, segments };
      } catch {
        // One unreadable track must not hide other tracks or prevent OCR fallback.
      }
    }
    return null;
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function extractSpeechAudio(bytes: Buffer) {
  const directory = await mkdtemp(join(tmpdir(), 'longdao-audio-'));
  try {
    const source = join(directory, 'source.bin'), audio = join(directory, 'speech.mp3');
    await writeFile(source, bytes);
    const media = await inspectMedia(source, true);
    if (!media.streams.some(s => s.codec_type === 'audio')) throw Object.assign(new Error('原视频没有音轨，无法提取口播；请提供带口播的视频'), { code: 'SOURCE_AUDIO_MISSING' });
    await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', '-protocol_whitelist', 'file,pipe', '-format_whitelist', localVideoFormats,
      '-i', source, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k', audio]);
    const buffer = await readFile(audio);
    if (!buffer.length || buffer.length > 24 * 1024 * 1024) throw new Error('口播音频为空或过大');
    return { buffer, durationSeconds: media.duration };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
