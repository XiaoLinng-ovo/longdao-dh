import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectMedia, localVideoFormats, mediaTool } from './speech-media.js';
import { synthesizeSpeech, type SpeechConfig } from './ai-providers/speech.js';
import type { RenderedMedia } from './media-renderer.js';

export type RemixShot = { sourceStartSeconds: number; sourceEndSeconds: number; voiceover: string; sellingPoint: string };
export type RemixTimeline = RemixShot & { outputStartSeconds: number; outputEndSeconds: number };
export type RemixRendered = RenderedMedia & { timeline: RemixTimeline[]; subtitleTiming: 'sentence-estimated'; voice: string; speechModel: string };

export function validateRemixShots(value: unknown, sourceDuration: number): RemixShot[] {
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new Error('原视频时长无效');
  if (!Array.isArray(value) || !value.length || value.length > 12) throw new Error('剪辑脚本须包含 1 至 12 个镜头，不能使用空脚本或文字模板代替');
  return value.map(item => {
    const shot = item as RemixShot;
    if (!shot || !Number.isFinite(shot.sourceStartSeconds) || !Number.isFinite(shot.sourceEndSeconds) || shot.sourceStartSeconds < 0 ||
      shot.sourceEndSeconds <= shot.sourceStartSeconds || shot.sourceEndSeconds > sourceDuration + 0.05 || shot.sourceEndSeconds - shot.sourceStartSeconds < 0.4 ||
      typeof shot.voiceover !== 'string' || !shot.voiceover.trim() || shot.voiceover.length > 180 || typeof shot.sellingPoint !== 'string' || !shot.sellingPoint.trim()) {
      throw new Error('镜头缺少有效的原视频起止时间、卖点或口播，或时间超出原视频范围；请重新生成脚本');
    }
    return { sourceStartSeconds: shot.sourceStartSeconds, sourceEndSeconds: Math.min(shot.sourceEndSeconds, sourceDuration), voiceover: shot.voiceover.trim(), sellingPoint: shot.sellingPoint.trim().slice(0, 300) };
  });
}

function assTime(seconds: number) {
  const cs = Math.round(seconds * 100);
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

export function remixSubtitles(timeline: {voiceover:string;outputStartSeconds:number;outputEndSeconds:number;placement?:'top'}[], canvas?: {width:number;height:number;shortVideo:boolean}): string {
  let header = '[Script Info]\nScriptType: v4.00+\nPlayResX: 720\nPlayResY: 1280\nWrapStyle: 2\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Microsoft YaHei,42,&H00FFFFFF,&H00FFFFFF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,48,48,150,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
  if(canvas){
    const scale=Math.min(canvas.width,canvas.height)/720,margin=Math.round(48*scale);
    header=header.replace('PlayResX: 720','PlayResX: '+canvas.width).replace('PlayResY: 1280','PlayResY: '+canvas.height)
      .replace(',42,',','+Math.round(42*scale)+',').replace(',48,48,150,1',','+margin+','+margin+','+Math.round(canvas.height*(canvas.shortVideo?0.18:0.12))+',1');
  }
  const events = timeline.flatMap(shot => {
    const clean = shot.voiceover.replace(/[\\{}\r\n\u0000-\u001f]/g, ' ');
    const chars = Array.from(clean), captions: string[] = [];
    if(canvas && /[a-zA-Z]/.test(clean) && clean.includes(' ')){
      const lines:string[]=[];let line='';
      for(const word of clean.split(/\s+/)){if(line&&(line+' '+word).length>30){lines.push(line);line=word;}else line+=(line?' ':'')+word;}
      if(line)lines.push(line);
      for(let i=0;i<lines.length;i+=2)captions.push(lines.slice(i,i+2).join('\\N'));
    }
    if(!captions.length)for (let index = 0; index < chars.length; index += 26) {
      const part = chars.slice(index, index + 26);
      captions.push(part.slice(0, 13).join('') + (part.length > 13 ? '\\N' + part.slice(13).join('') : ''));
    }
    return captions.map((caption, index) => {
      const duration = (shot.outputEndSeconds - shot.outputStartSeconds) / captions.length;
      return `Dialogue: 0,${assTime(shot.outputStartSeconds + index * duration)},${assTime(shot.outputStartSeconds + (index + 1) * duration)},Default,,0,0,0,,${shot.placement==='top'?'{\\an8}':''}${caption}`;
    });
  });
  return header + events.join('\n') + '\n';
}

/** Use only workspace-owned source bytes; replace original audio, never clone a speaker. */
export async function renderSourceRemix(input: { source: Buffer; shots: RemixShot[]; speech: SpeechConfig; durationSeconds?: 5; onProgress?: (completed: number, total: number) => Promise<void> }): Promise<RemixRendered> {
  const directory = await mkdtemp(join(tmpdir(), 'longdao-remix-'));
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  try {
    const sourcePath = join(directory, 'source.bin'); await writeFile(sourcePath, input.source);
    const source = await inspectMedia(sourcePath, true);
    const track = source.streams.find(s => s.codec_type === 'video');
    if (!track?.width || !track.height || track.width > 4096 || track.height > 4096) throw new Error('原视频尺寸无效或超过 4096 限制');
    const shots = validateRemixShots(input.shots, source.duration), timeline: RemixTimeline[] = [];
    let cursor = 0;
    for (const [index, shot] of shots.entries()) {
      const voiceFile = join(directory, `voice-${index}.wav`), clip = join(directory, `clip-${index}.mp4`), segment = join(directory, `segment-${index}.mp4`);
      await writeFile(voiceFile, await synthesizeSpeech(input.speech, shot.voiceover));
      const audio = await inspectMedia(voiceFile);
      if (!audio.streams.some(s => s.codec_type === 'audio') || audio.duration > 30) throw new Error('单镜头配音须为 30 秒以内可解码音频');
      const duration = Math.ceil((audio.duration + 0.12) * 24) / 24;
      if (cursor + duration > 120) throw new Error('新配音总时长超过 120 秒，请缩短脚本');
      await mediaTool(ffmpeg, ['-v', 'error', '-y', '-protocol_whitelist', 'file,pipe', '-format_whitelist', localVideoFormats,
        '-ss', String(shot.sourceStartSeconds), '-i', sourcePath, '-t', String(shot.sourceEndSeconds - shot.sourceStartSeconds), '-map', '0:v:0', '-an',
        '-vf', 'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', clip]);
      await mediaTool(ffmpeg, ['-v', 'error', '-y', '-stream_loop', '-1', '-i', clip, '-i', voiceFile,
        '-t', String(duration), '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-af', 'apad', '-c:a', 'aac', '-ar', '48000', '-ac', '2', segment]);
      timeline.push({ ...shot, outputStartSeconds: cursor, outputEndSeconds: cursor + duration }); cursor += duration;
      await input.onProgress?.(index + 1, shots.length);
    }
    await writeFile(join(directory, 'segments.txt'), timeline.map((_, index) => `file 'segment-${index}.mp4'`).join('\n'));
    await writeFile(join(directory, 'captions.ass'), remixSubtitles(timeline), 'utf8');
    await mediaTool(ffmpeg, ['-v', 'error', '-y', '-f', 'concat', '-safe', '1', '-i', 'segments.txt', '-vf', 'subtitles=captions.ass',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', 'output.mp4'], directory);
    let final = await inspectMedia(join(directory, 'output.mp4'), true);
    if (!final.streams.some(s => s.codec_type === 'video') || !final.streams.some(s => s.codec_type === 'audio') || Math.abs(final.duration - cursor) > 1) throw new Error('成片校验失败：音画轨道缺失或时长异常');
    let outputFile = 'output.mp4';
    if (input.durationSeconds === 5) {
      if (cursor > 7.5) throw new Error('所选成片时长为 5 秒，请缩短配音脚本后重试');
      const speed = final.duration / 5;
      const tempos: number[] = [];
      let remaining = speed;
      while (remaining < 0.5) { tempos.push(0.5); remaining /= 0.5; }
      tempos.push(remaining);
      outputFile = 'trial.mp4';
      await mediaTool(ffmpeg, ['-v', 'error', '-y', '-i', 'output.mp4', '-t', '5',
        '-vf', 'setpts=PTS/' + speed + ',fps=24,tpad=stop_mode=clone:stop_duration=5',
        '-af', tempos.map(tempo => 'atempo=' + tempo).join(',') + ',apad',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', outputFile], directory);
      final = await inspectMedia(join(directory, outputFile), true);
      if (Math.abs(final.duration - 5) > 0.15) throw new Error('5 秒成片时长校验失败');
      for (const shot of timeline) {
        shot.outputStartSeconds /= speed;
        shot.outputEndSeconds = Math.min(5, shot.outputEndSeconds / speed);
      }
      timeline[timeline.length - 1].outputEndSeconds = 5;
    }
    await mediaTool(ffmpeg, ['-v', 'error', '-y', '-i', outputFile, '-frames:v', '1', 'poster.png'], directory);
    const buffer = await readFile(join(directory, outputFile));
    return { buffer, mimeType: 'video/mp4', byteSize: buffer.length, width: 720, height: 1280, durationSeconds: final.duration,
      poster: await readFile(join(directory, 'poster.png')), kind: 'video', timeline, subtitleTiming: 'sentence-estimated', voice: input.speech.voice, speechModel: input.speech.speechModel };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
