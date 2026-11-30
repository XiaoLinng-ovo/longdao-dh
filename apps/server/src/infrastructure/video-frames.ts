import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_VIDEO_BYTES } from './video-ingest.js';
import { planReferenceVisuals } from './reference-visual-policy.js';
import { createHash } from 'node:crypto';
import { surveyReferenceScenes,planAdaptiveReferenceVisuals } from './reference-scene-survey.js';
import {surveyReferenceMotion,planMotionReferenceVisuals} from './reference-motion-survey.js';

export type VideoFrame = { timestampSeconds: number; buffer: Buffer };
export type ReferenceFrameSampling = {method:'presentation-resample-8fps';sampleRate:8;sourceSha256:string;maxTemporalErrorSeconds:0.25;holdsRepeatedFrames:true};
export function validateReferenceFrameSampling(value:unknown,sourceSha256:string):ReferenceFrameSampling {
  const v=value as ReferenceFrameSampling;
  if(!v||v.method!=='presentation-resample-8fps'||v.sampleRate!==8||!(/^[a-f0-9]{64}$/.test(sourceSha256))||
    v.sourceSha256!==sourceSha256||v.maxTemporalErrorSeconds!==.25||v.holdsRepeatedFrames!==true)
    throw new Error('采样恢复凭据与源文件或时间精度不一致');
  return {method:v.method,sampleRate:8,sourceSha256,maxTemporalErrorSeconds:.25,holdsRepeatedFrames:true};
}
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
export async function extractVideoFrames(buffer: Buffer, adaptive = false, windowed = false, samplingVersion = 1,motionEnabled=false) {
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
    const sceneSurvey=windowed&&samplingVersion===2?{...await surveyReferenceScenes(input,durationSeconds),sourceSha256:createHash('sha256').update(buffer).digest('hex')}:undefined;
    if(motionEnabled&&(!windowed||!sceneSurvey))throw new Error('运动测量需要完整窗口和场景扫描策略');
    const motionSurvey=motionEnabled&&sceneSurvey?await surveyReferenceMotion(input,durationSeconds,sceneSurvey.sourceSha256,sceneSurvey.boundaries):undefined;
    const ratios = adaptive ? Array.from({length: Math.min(16, Math.max(8, Math.ceil(durationSeconds / 4)))}, (_, i) => i) : [];
    const sampleRatios = adaptive ? ratios.map((_, i) => 0.01 + 0.98 * i / (ratios.length - 1)) : [0.02, 0.33, 0.66, 0.9];
    const timestamps = windowed ? (motionSurvey?planMotionReferenceVisuals(durationSeconds,sceneSurvey!.boundaries,motionSurvey):sceneSurvey?planAdaptiveReferenceVisuals(durationSeconds,sceneSurvey.boundaries):planReferenceVisuals(durationSeconds)).flatMap(window => window.timestamps) :
      sampleRatios.map(ratio => Number((Math.max(0, durationSeconds - 0.1) * ratio).toFixed(3)));
    const extract = async (path:string,resampled=false) => {
      frames.length=0;
      for (const timestampSeconds of timestamps) {
        const output = join(directory, `frame-${frames.length}.jpg`);
        await rm(output,{force:true});
        await run(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', [
          '-v', 'error', '-y', '-threads', '1', '-filter_threads', '1', '-protocol_whitelist', 'file,pipe',
          '-format_whitelist', localInputFormats, '-max_pixels', String(maxVideoPixels), '-ss', String(resampled?Math.floor(timestampSeconds*8)/8:timestampSeconds), '-i', path,
          '-map', '0:v:0', '-frames:v', '1', '-vf', "scale=w='min(960,iw)':h='min(960,ih)':force_original_aspect_ratio=decrease",
          '-threads', '1', '-q:v', '3', output,
        ], 30_000);
        const size = (await stat(output)).size;
        if (!size || size > 2 * 1024 * 1024) throw new Error('视频关键帧为空或超过大小限制');
        frames.push({ timestampSeconds, buffer: await readFile(output) });
      }
    };
    let frameSampling:ReferenceFrameSampling|undefined;
    const rateParts=typeof track.avg_frame_rate==='string'?track.avg_frame_rate.split('/').map(Number):[];
    const rate=rateParts.length===2&&rateParts[1]>0?rateParts[0]/rateParts[1]:NaN;
    let needsProxy=windowed&&samplingVersion===2&&Number.isFinite(rate)&&rate>0&&rate<8;
    try {if(!needsProxy)await extract(input);}
    catch(error) {
      if(!windowed||samplingVersion!==2)throw error;
      needsProxy=true;
    }
    if(needsProxy) {
      const proxy=join(directory,'sampling.mp4');
      // Decode the entire video without padding: a missing video tail must not be invented.
      await run(process.env.FFMPEG_PATH?.trim()||'ffmpeg',[
        '-v','error','-xerror','-y','-threads','1','-filter_threads','1','-protocol_whitelist','file,pipe',
        '-format_whitelist',localInputFormats,'-max_pixels',String(maxVideoPixels),'-err_detect','explode','-i',input,
        '-map','0:v:0','-an','-vf',"setpts=PTS-STARTPTS,scale=w='min(960,iw)':h='min(960,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=fps=8:round=up",
        '-c:v','libx264','-preset','ultrafast','-crf','18','-pix_fmt','yuv420p','-threads','1','-g','8',
        '-t',String(durationSeconds),'-frames:v',String(Math.ceil(durationSeconds*8)+1),'-fs',String(MAX_VIDEO_BYTES),proxy,
      ],120000);
      const normalized=JSON.parse(await run(process.env.FFPROBE_PATH?.trim()||'ffprobe',[
        '-v','error','-protocol_whitelist','file,pipe','-format_whitelist',localInputFormats,'-show_streams','-of','json',proxy,
      ],30000)).streams?.find((stream:{codec_type:string})=>stream.codec_type==='video');
      const count=Number(normalized?.nb_frames),span=Number(normalized?.duration);
      if(!Number.isInteger(count)||count<Math.ceil(durationSeconds*8)||count>Math.ceil(durationSeconds*8)+1||
        !Number.isFinite(span)||span<durationSeconds||span>durationSeconds+.25||(await stat(proxy)).size>MAX_VIDEO_BYTES)
        throw new Error('本地采样恢复未覆盖完整原视频，未补齐缺失画面继续分析');
      await extract(proxy,true);
      frameSampling={method:'presentation-resample-8fps',sampleRate:8,sourceSha256:createHash('sha256').update(buffer).digest('hex'),maxTemporalErrorSeconds:.25,holdsRepeatedFrames:true};
    }
    return { frames, durationSeconds, width: Number(track.width), height: Number(track.height),sceneSurvey,motionSurvey,frameSampling, hasAudioTrack: probe.streams.some((stream: {codec_type: string}) => stream.codec_type === 'audio') };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
