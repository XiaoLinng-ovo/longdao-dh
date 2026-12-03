import { createHash } from 'node:crypto';
import { mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mediaTool,inspectMedia,localVideoFormats } from './speech-media.js';
import { screenOutputMedia } from './output-media-screening.js';
import type { OriginalRendered } from './original-renderer.js';
import { verifyOriginalAudio,type OriginalAudioIntegrity } from './original-audio-integrity.js';
import { mediaAssemblyMaxSeconds } from './original-media-timing-policy.js';

export type LocalAudioRepairReceipt={version:1;kind:'volume-gain';sourceSha256:string;mediaSha256:string;videoEssenceSha256:string;gainDb:number;videoUnchanged:true;revalidated:true;audioIntegrity:OriginalAudioIntegrity};

const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
export async function repairLowOutputAudio(media:OriginalRendered,signal?:AbortSignal):Promise<{media:OriginalRendered;receipt:LocalAudioRepairReceipt}|null>{
  const shots=media.timeline.map(s=>({index:s.index,start:s.frameTiming.startFrame/24,end:s.frameTiming.endFrame/24,cameraMotionExpected:false}));
  const before=await screenOutputMedia({bytes:media.buffer,durationSeconds:media.durationSeconds,mediaDuration:media.mediaDuration,width:media.width,height:media.height,voiceExpected:true,shots,signal});
  const audio=before.audio;
  // Gain cannot restore clipped samples, absent speech or silence. Never synthesize replacement audio here.
  if(before.failures.length||!before.reviewReasons.includes('OUTPUT_SPEECH_VOLUME_LOW')||!audio||audio.digitalSilence||audio.rmsDbfs===null||audio.peakDbfs===null||audio.clippedFraction>.001)return null;
  const gainDb=Math.min(24,-24-audio.rmsDbfs,-3-audio.peakDbfs);
  if(!Number.isFinite(gainDb)||gainDb<=0||audio.rmsDbfs+gainDb < -44)return null;
  const dir=await mkdtemp(join(tmpdir(),'longdao-output-audio-repair-'));
  try{
    await writeFile(join(dir,'source.mp4'),media.buffer);
    const run=(args:string[])=>mediaTool(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-threads','1','-filter_threads','1','-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,...args],dir,120000,signal);
    const videoHash=async(name:string)=>(await run(['-i',name,'-map','0:v:0','-c:v','copy','-an','-f','hash','-hash','sha256','pipe:1'])).toString().trim();
    const originalVideoHash=await videoHash('source.mp4');
    const count=media.audioIntegrity.sampleCount;
    if(!Number.isSafeInteger(count)||count<1||count>Math.round(48000*mediaAssemblyMaxSeconds(media.mediaDuration)))throw new Error('本地音频修复缺少可信采样计划');
    const pcm=await run(['-i','source.mp4','-map','0:a:0','-vn','-af','volume='+gainDb.toFixed(6)+'dB,atrim=end_sample='+count,'-ar','48000','-ac','2','-c:a','pcm_s16le','-f','s16le','pipe:1']);
    if(pcm.length!==count*4)throw new Error('本地音频修复采样数变化');
    await writeFile(join(dir,'gain.pcm'),pcm);
    const plan={sampleRate:48000 as const,channels:2 as const,sampleCount:count,pcmSha256:sha(pcm),segments:media.audioIntegrity.segments.map(s=>({...s,pcmSha256:sha(pcm.subarray(s.startSample*4,(s.startSample+s.sampleCount)*4))}))};
    await run(['-y','-i','source.mp4','-f','s16le','-ar','48000','-ac','2','-i','gain.pcm','-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','192k','-map_metadata','-1','-movflags','+faststart','repaired.mp4']);
    const buffer=await readFile(join(dir,'repaired.mp4'));
    const inspected=await inspectMedia(join(dir,'repaired.mp4'),true,signal);
    const repairedVideoHash=await videoHash('repaired.mp4');
    if(!/^SHA256=[a-f0-9]{64}$/.test(originalVideoHash)||repairedVideoHash!==originalVideoHash||Math.abs(inspected.duration-media.durationSeconds)>.05)
      throw new Error('本地音频修复影响范围无法证明: videoUnchanged='+(repairedVideoHash===originalVideoHash)+', duration='+inspected.duration+', expected='+media.durationSeconds);
    const after=await screenOutputMedia({bytes:buffer,durationSeconds:media.durationSeconds,mediaDuration:media.mediaDuration,width:media.width,height:media.height,voiceExpected:true,shots,signal});
    if(after.failures.length||after.reviewReasons.some(code=>code==='OUTPUT_SPEECH_VOLUME_LOW'||code==='OUTPUT_AUDIO_CLIPPING_CANDIDATE'))throw new Error('本地音频修复未通过重新校验');
    const audioIntegrity=await verifyOriginalAudio({path:join(dir,'repaired.mp4'),plan,signal,mediaDuration:media.mediaDuration});
    const receipt:LocalAudioRepairReceipt={version:1,kind:'volume-gain',sourceSha256:sha(media.buffer),mediaSha256:sha(buffer),videoEssenceSha256:originalVideoHash.slice(7),gainDb,videoUnchanged:true,revalidated:true,audioIntegrity};
    return {media:{...media,buffer,byteSize:buffer.length,assemblyIntegrity:{...media.assemblyIntegrity,sourceSha256:receipt.mediaSha256},audioIntegrity,localAudioRepair:receipt},receipt};
  }finally{await rm(dir,{recursive:true,force:true});}
}
