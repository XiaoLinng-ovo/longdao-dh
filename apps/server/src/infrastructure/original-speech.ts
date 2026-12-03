import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {SpeechConfig} from './ai-providers/speech.js';
import {inspectMedia} from './speech-media.js';
import {withMediaTaskProgress} from './media-task-progress.js';
import {planOriginalTiming} from './original-timing.js';
import {OriginalSpeechError} from './original-speech-errors.js';
import type {OriginalShot} from './original-plan.js';
import { MAX_DECODED_VIDEO_CLIP_SECONDS } from './ai-providers/seedance-capabilities.js';

export const ORIGINAL_NATURAL_SPEECH_TEMPO=1.05;
export const originalSpeechCacheVersion=1;
export const speechSha256=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
export function speechExecutionFingerprint(config:SpeechConfig) {
  return createHash('sha256').update(JSON.stringify({id:config.configId,
    base:config.baseUrl.trim().replace(/\/+$/u,'').replace(/\/v1$/u,''),model:config.speechModel,voice:config.voice,key:config.apiKey})).digest('hex');
}
export function originalSpeechFingerprint(config:SpeechConfig,text:string,language:string,seconds:number) {
  return createHash('sha256').update(JSON.stringify([originalSpeechCacheVersion,speechExecutionFingerprint(config),text,language,seconds])).digest('hex');
}
export type PreparedOriginalSpeech={bytes:Buffer;durationSeconds:number};
export function validateSpeechBytes(bytes:Buffer) {
  if(bytes.length<44||bytes.length>16*1024*1024||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE') {
    throw new OriginalSpeechError('ORIGINAL_SPEECH_CACHE_INVALID', '配音缓存不是有效的 WAV 文件，请联系管理员核对，不能自动重新付费合成');
  }
}
export async function inspectOriginalSpeech(bytes:Buffer,onProgress?:()=>Promise<void>):Promise<number> {
  validateSpeechBytes(bytes);
  const dir=await mkdtemp(join(tmpdir(),'longdao-speech-check-'));
  try {
    await writeFile(join(dir,'voice.wav'),bytes);
    const media=await withMediaTaskProgress(onProgress,signal=>inspectMedia(join(dir,'voice.wav'),false,signal));
    if(!media.streams.some(s=>s.codec_type==='audio')||!Number.isFinite(media.duration)||media.duration<0.3||media.duration>MAX_DECODED_VIDEO_CLIP_SECONDS) {
      throw new OriginalSpeechError('ORIGINAL_SPEECH_INVALID', '配音音轨或时长无效，请调整口播后重新确认');
    }
    return media.duration;
  } finally {await rm(dir,{recursive:true,force:true});}
}
export type OriginalSpeechStore={
  claim:()=>Promise<'claimed'|'ready'|'uncertain'>;
  read:()=>Promise<PreparedOriginalSpeech>;
  save:(speech:PreparedOriginalSpeech)=>Promise<void>;
};
/** A durable claim precedes dispatch. Unknown outcomes must never be synthesized again automatically. */
export async function cachedOriginalSpeech(input:{store:OriginalSpeechStore;synthesize:()=>Promise<Buffer>;inspect:(bytes:Buffer)=>Promise<number>}) {
  const state=await input.store.claim();
  if(state==='ready')return input.store.read();
  if(state!=='claimed')throw new OriginalSpeechError('ORIGINAL_SPEECH_SUBMISSION_UNCERTAIN', '上次配音提交结果不明确，已停止重复合成；请联系管理员核对语音服务记录');
  const bytes=await input.synthesize();
  const result={bytes,durationSeconds:await input.inspect(bytes)};
  await input.store.save(result);
  return result;
}
/** Iterate every version before the caller may dispatch its first new video. Keep only one WAV in memory. */
export async function preflightOriginalSpeech(input:{plans:Array<{shots:OriginalShot[]}>;load:(shot:OriginalShot,variant:number,index:number)=>Promise<PreparedOriginalSpeech>;
  strict:boolean;durationSeconds?:number;onStage?:(stage:string)=>Promise<void>}) {
  for(const [variant,plan]of input.plans.entries()) {
    let startFrame=0;
    for(const [index,shot]of plan.shots.entries()) {
      await input.onStage?.('全量配音预检：第 '+(variant+1)+'/'+input.plans.length+' 版，镜头 '+(index+1)+'/'+plan.shots.length);
      const speech=await input.load(shot,variant,index);
      try {
        const timing=planOriginalTiming({startFrame,requestedDurationSeconds:input.durationSeconds===undefined?Math.max(0.5,speech.durationSeconds):shot.durationSeconds,
          speechDurationSeconds:speech.durationSeconds,maxSpeechTempo:input.strict?ORIGINAL_NATURAL_SPEECH_TEMPO:undefined});
        startFrame=timing.frameTiming.endFrame;
      } catch(error) {
        if(error instanceof Error)error.message='第 '+(variant+1)+' 版镜头 '+(index+1)+'：'+error.message;
        throw error;
      }
    }
  }
}
