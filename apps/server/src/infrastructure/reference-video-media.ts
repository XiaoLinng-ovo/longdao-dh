import { spawn } from 'node:child_process';
import { writeFile, readFile, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { HttpError } from './http.js';
import { MAX_VIDEO_BYTES } from './video-ingest.js';
import { validateReferenceVideoPolicy, type ReferenceVideoPolicy } from './reference-video-policy.js';
import {createReferenceVideoTemp} from './reference-video-temp.js';

export type ReferenceVideoClip = { version:1; sourceSha256:string; clipSha256:string; startSeconds:number; endSeconds:number;
  encodedDurationSeconds:number; width:number; height:number; proxyFps:8; sampleFps:2; audioIncluded:false;
  timestampBasis:'clip-relative-seconds'; byteSize:number; dataUrl:string };
const formats='mov,matroska,webm,avi,mpegts,mpeg,m4v,flv,ogg';
const failure=(code:string)=>new HttpError(409,code,'原片视频窗口无法安全准备，未提交模型请求');
type Temp=Awaited<ReturnType<typeof createReferenceVideoTemp>>;
async function run(temp:Temp,binary:string,args:string[],signal?:AbortSignal,timeout=60000):Promise<string> {
  signal?.throwIfAborted();
  await temp.launching();
  if(signal?.aborted){await temp.toolClosed();signal.throwIfAborted();}
  let child:ReturnType<typeof spawn>;
  try{child=spawn(binary,args,{windowsHide:true});}catch{await temp.toolClosed();throw failure('REFERENCE_VIDEO_TOOL_UNAVAILABLE');}
  return new Promise((resolve,reject)=>{
    let output='',problem:unknown;
    const stop=(reason:unknown)=>{problem??=reason;child.kill();};
    const timer=setTimeout(()=>stop(failure('REFERENCE_VIDEO_ENCODE_TIMEOUT')),timeout);
    const abort=()=>stop(signal?.reason??failure('REFERENCE_VIDEO_ENCODE_CANCELLED'));
    signal?.addEventListener('abort',abort,{once:true});
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
    child.stdout!.on('data',chunk=>{output+=chunk.toString();if(output.length>100000)stop(failure('REFERENCE_VIDEO_PROBE_LIMIT'));});
    child.stderr!.resume();
    let registration=Promise.resolve();
    child.on('error',()=>{problem??=failure('REFERENCE_VIDEO_TOOL_UNAVAILABLE');});
    child.on('close',code=>{
      cleanup();
      void(async()=>{await registration;await temp.toolClosed();if(problem)reject(problem);else if(code===0)resolve(output);else reject(failure('REFERENCE_VIDEO_DECODE_FAILED'));})().catch(reject);
    });
    if(child.pid)registration=temp.launched(child.pid).catch(error=>{stop(error);});
    if(signal?.aborted)abort();
  });
}
async function probe(temp:Temp,path:string,signal?:AbortSignal) {
  const raw=await run(temp,process.env.FFPROBE_PATH?.trim()||'ffprobe',['-v','error','-protocol_whitelist','file,pipe',
    '-format_whitelist',formats,'-show_streams','-show_format','-of','json',path],signal,30000);
  try { return JSON.parse(raw) as {streams?:{codec_type?:string;width?:number;height?:number;duration?:string}[];format?:{duration?:string}}; }
  catch { throw failure('REFERENCE_VIDEO_PROBE_INVALID'); }
}

/** Write the private source once, encode one bounded silent proxy at a time, and never publish it to object storage. */
export async function createReferenceVideoSource(bytes:Buffer,value:ReferenceVideoPolicy,signal?:AbortSignal) {
  const policy=validateReferenceVideoPolicy(value);
  if(!bytes.length||bytes.length>MAX_VIDEO_BYTES)throw failure('REFERENCE_VIDEO_SOURCE_SIZE_INVALID');
  const temp=await createReferenceVideoTemp(),directory=temp.directory,input=join(directory,'source.bin');
  let closed=false,busy=false;
  const close=async()=>{if(busy)throw failure('REFERENCE_VIDEO_SOURCE_BUSY');if(!closed){await temp.close();closed=true;}};
  try {
    await writeFile(input,bytes);signal?.throwIfAborted();
    const source=await probe(temp,input,signal),track=source.streams?.find(stream=>stream.codec_type==='video');
    const duration=Number(source.format?.duration??track?.duration);
    if(!track||!Number.isFinite(duration)||duration<=0||duration>600||!track.width||!track.height||track.width>4096||track.height>4096)
      throw failure('REFERENCE_VIDEO_SOURCE_INVALID');
    const sourceSha256=createHash('sha256').update(bytes).digest('hex');
    return {duration,sourceSha256,close,async clip(start:number,end:number,clipSignal?:AbortSignal):Promise<ReferenceVideoClip>{
      if(busy)throw failure('REFERENCE_VIDEO_SOURCE_BUSY');
      busy=true;
      try {
      if(closed||!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>duration||end-start>policy.maxClipSeconds)
        throw failure('REFERENCE_VIDEO_WINDOW_INVALID');
      const output=join(directory,'window.mp4');await rm(output,{force:true});
      await run(temp,process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-v','error','-xerror','-y','-threads','1','-filter_threads','1',
        '-protocol_whitelist','file,pipe','-format_whitelist',formats,'-max_pixels',String(4096*4096),'-err_detect','explode',
        '-ss',String(start),'-i',input,'-t',String(end-start),'-map','0:v:0','-an','-sn','-dn','-map_metadata','-1',
        '-vf',"setpts=PTS-STARTPTS,scale=w='min(512,iw)':h='min(512,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=fps=8:round=up",
        '-c:v','libx264','-preset','veryfast','-crf','23','-pix_fmt','yuv420p','-threads','1','-movflags','+faststart',
        '-fs',String(policy.maxClipBytes),output],clipSignal);
      const size=(await stat(output)).size;
      if(size<=0||size>policy.maxClipBytes)throw failure('REFERENCE_VIDEO_CLIP_SIZE_INVALID');
      const observed=await probe(temp,output,clipSignal),video=observed.streams?.find(stream=>stream.codec_type==='video');
      const encodedDurationSeconds=Number(observed.format?.duration??video?.duration);
      if(!video||!video.width||!video.height||video.width>512||video.height>512||observed.streams?.some(stream=>stream.codec_type!=='video')
        ||!Number.isFinite(encodedDurationSeconds)||Math.abs(encodedDurationSeconds-(end-start))>.13)
        throw failure('REFERENCE_VIDEO_CLIP_COVERAGE_INVALID');
      const clipBytes=await readFile(output);clipSignal?.throwIfAborted();
      return {version:1,sourceSha256,clipSha256:createHash('sha256').update(clipBytes).digest('hex'),startSeconds:start,endSeconds:end,
        encodedDurationSeconds,width:video.width,height:video.height,proxyFps:8,sampleFps:2,audioIncluded:false,
        timestampBasis:'clip-relative-seconds',byteSize:size,dataUrl:'data:video/mp4;base64,'+clipBytes.toString('base64')};
      } finally {busy=false;}
    }};
  }catch(error){await close();throw error;}
}

export function validateReferenceVideoClip(value:unknown,policy:ReferenceVideoPolicy):ReferenceVideoClip {
  const clip=value as ReferenceVideoClip;
  const keys=['version','sourceSha256','clipSha256','startSeconds','endSeconds','encodedDurationSeconds','width','height',
    'proxyFps','sampleFps','audioIncluded','timestampBasis','byteSize','dataUrl'];
  if(!clip||typeof clip!=='object'||Array.isArray(clip)||Object.keys(clip).length!==keys.length||!keys.every(key=>Object.hasOwn(clip,key))
    ||clip.version!==1||![clip.sourceSha256,clip.clipSha256].every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))
    ||![clip.startSeconds,clip.endSeconds,clip.encodedDurationSeconds].every(n=>typeof n==='number'&&Number.isFinite(n))
    ||clip.startSeconds<0||clip.endSeconds<=clip.startSeconds||clip.endSeconds>600||clip.endSeconds-clip.startSeconds>policy.maxClipSeconds
    ||Math.abs(clip.encodedDurationSeconds-(clip.endSeconds-clip.startSeconds))>.13||clip.encodedDurationSeconds<=0
    ||![clip.width,clip.height].every(n=>Number.isInteger(n)&&n>=2&&n<=512)||clip.proxyFps!==8||clip.sampleFps!==policy.sampleFps
    ||clip.audioIncluded!==false||clip.timestampBasis!=='clip-relative-seconds'||!Number.isSafeInteger(clip.byteSize)
    ||clip.byteSize<=0||clip.byteSize>policy.maxClipBytes||typeof clip.dataUrl!=='string'
    ||clip.dataUrl.length>Math.ceil(policy.maxClipBytes/3)*4+40||!/^data:video\/mp4;base64,[A-Za-z0-9+/]+={0,2}$/.test(clip.dataUrl))
    throw failure('REFERENCE_VIDEO_CLIP_INVALID');
  const bytes=Buffer.from(clip.dataUrl.slice('data:video/mp4;base64,'.length),'base64');
  if(bytes.length!==clip.byteSize||bytes.length<12||bytes.toString('ascii',4,8)!=='ftyp'
    ||createHash('sha256').update(bytes).digest('hex')!==clip.clipSha256
    ||bytes.toString('base64')!==clip.dataUrl.slice('data:video/mp4;base64,'.length))throw failure('REFERENCE_VIDEO_CLIP_INVALID');
  return clip;
}

export function validateReferenceVideoEvidence(value:unknown,policy:ReferenceVideoPolicy,sourceSha256:string,start:number,end:number) {
  const v=value as Omit<ReferenceVideoClip,'dataUrl'>;
  const keys=['version','sourceSha256','clipSha256','startSeconds','endSeconds','encodedDurationSeconds','width','height',
    'proxyFps','sampleFps','audioIncluded','timestampBasis','byteSize'];
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(key=>Object.hasOwn(v,key))
    ||v.version!==1||!/^[a-f0-9]{64}$/.test(sourceSha256)||v.sourceSha256!==sourceSha256||typeof v.clipSha256!=='string'||!/^[a-f0-9]{64}$/.test(v.clipSha256)
    ||!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>600
    ||v.startSeconds!==start||v.endSeconds!==end||end-start>policy.maxClipSeconds
    ||typeof v.encodedDurationSeconds!=='number'||!Number.isFinite(v.encodedDurationSeconds)||v.encodedDurationSeconds<=0
    ||Math.abs(v.encodedDurationSeconds-(end-start))>.13||![v.width,v.height].every(n=>Number.isInteger(n)&&n>=2&&n<=512)
    ||v.proxyFps!==8||v.sampleFps!==policy.sampleFps||v.audioIncluded!==false||v.timestampBasis!=='clip-relative-seconds'
    ||!Number.isSafeInteger(v.byteSize)||v.byteSize<=0||v.byteSize>policy.maxClipBytes)throw failure('REFERENCE_VIDEO_EVIDENCE_INVALID');
  return v;
}
