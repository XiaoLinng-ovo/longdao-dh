import { validateMediaDurationReceipt, type MediaDurationReceipt } from './original-media-timing-policy.js';
import { createHash } from 'node:crypto';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectMedia,mediaTool,localVideoFormats } from './speech-media.js';

const width=128,height=72,frameBytes=width*height,sampleFps=2;
export type ScreeningShot={index:number;start:number;end:number;cameraMotionExpected:boolean};
type Interval={start:number;end:number};
function intervals(flags:boolean[],duration:number):Interval[] {
  const result:Interval[]=[];let start:number|null=null;
  for(let i=0;i<=flags.length;i++) {
    if(flags[i]&&start===null)start=i/sampleFps;
    if(!flags[i]&&start!==null){result.push({start,end:Math.min(duration,i/sampleFps)});start=null;}
  }
  return result;
}

export function analyzeScreeningSamples(input:{pixels:Buffer;pcm:Buffer|null;duration:number;voiceExpected:boolean;shots:ScreeningShot[]}) {
  const failures:string[]=[],reviewReasons:string[]=[];
  if(!input.pixels.length||input.pixels.length%frameBytes!==0)throw new Error('成片低成本筛查解码帧不完整');
  const frameCount=input.pixels.length/frameBytes;
  if(frameCount<Math.floor(input.duration*sampleFps)-1)throw new Error('成片低成本筛查未覆盖完整时长');
  const black:boolean[]=[],frozen:boolean[]=[];
  for(let i=0;i<frameCount;i++) {
    const frame=input.pixels.subarray(i*frameBytes,(i+1)*frameBytes);let dark=0,difference=0;
    for(let p=0;p<frameBytes;p++) {
      if(frame[p]<=12)dark++;
      if(i>0)difference+=Math.abs(frame[p]-input.pixels[(i-1)*frameBytes+p]);
    }
    black.push(dark/frameBytes>=.98);
    frozen.push(i===0?false:difference/frameBytes<=.25);
  }
  const blackIntervals=intervals(black,input.duration),frozenIntervals=intervals(frozen,input.duration).filter(item=>item.end-item.start>=1.5);
  const blackSeconds=blackIntervals.reduce((sum,item)=>sum+item.end-item.start,0);
  if(blackSeconds>=input.duration*.9)failures.push('OUTPUT_NEARLY_ALL_BLACK');
  else if(blackIntervals.some(item=>item.end-item.start>=.5))reviewReasons.push('OUTPUT_BLACK_CANDIDATE');
  const frozenMotionShots=input.shots.filter(shot=>shot.cameraMotionExpected&&frozenIntervals.reduce((sum,item)=>sum+Math.max(0,Math.min(item.end,shot.end)-Math.max(item.start,shot.start)),0)>=(shot.end-shot.start)*.75).map(shot=>shot.index);
  if(frozenMotionShots.length)reviewReasons.push('OUTPUT_EXPECTED_CAMERA_MOTION_NOT_OBSERVED');
  let audio:{samples:number;rmsDbfs:number|null;peakDbfs:number|null;digitalSilence:boolean;clippedFraction:number}|null=null;
  if(input.pcm) {
    if(!input.pcm.length||input.pcm.length%2)throw new Error('成片低成本筛查音轨采样不完整');
    const samples=input.pcm.length/2;let sum=0,peak=0,clipped=0;
    if(samples<input.duration*8000-8000)throw new Error('成片低成本筛查音轨未覆盖完整时长');
    for(let i=0;i<samples;i++){const sample=Math.abs(input.pcm.readInt16LE(i*2));sum+=sample*sample;peak=Math.max(peak,sample);if(sample>=32760)clipped++;}
    audio={samples,rmsDbfs:sum?20*Math.log10(Math.sqrt(sum/samples)/32768):null,peakDbfs:peak?20*Math.log10(peak/32768):null,digitalSilence:sum===0,clippedFraction:clipped/samples};
    if(input.voiceExpected&&audio.digitalSilence)failures.push('OUTPUT_SPEECH_AUDIO_SILENT');
    else if(input.voiceExpected&&audio.rmsDbfs!==null&&audio.rmsDbfs < -45)reviewReasons.push('OUTPUT_SPEECH_VOLUME_LOW');
    if(audio.clippedFraction>.001)reviewReasons.push('OUTPUT_AUDIO_CLIPPING_CANDIDATE');
  }else if(input.voiceExpected)failures.push('OUTPUT_AUDIO_TRACK_MISSING');
  return {version:1,status:failures.length?'failed' as const:reviewReasons.length?'review-required' as const:'passed' as const,
    failures,reviewReasons,sampledFrames:frameCount,sampleFps,blackIntervals,frozenIntervals,frozenMotionShots,audio,
    contentVerification:'not-performed' as const,
    limitations:['降采样灰度只用于异常候选筛查，不证明商品身份、动作或运镜正确；冻结候选不是自动退片依据。']};
}

export async function screenOutputMedia(input:{bytes:Buffer;durationSeconds:number;mediaDuration?:MediaDurationReceipt;width:number;height:number;voiceExpected:boolean;shots:ScreeningShot[];signal?:AbortSignal}) {
  if(input.mediaDuration) {
    validateMediaDurationReceipt(input.mediaDuration);
    if(Math.abs(input.mediaDuration.measuredSeconds-input.durationSeconds)>0.002)throw new Error('成片筛查时长与适配凭据不一致');
    const end=input.shots.at(-1)?.end;
    if(end===undefined||Math.abs(end-input.mediaDuration.outputSeconds)>0.002)throw new Error('成片帧时间线与适配凭据不一致');
  }
  if(!Number.isFinite(input.durationSeconds)||input.durationSeconds<4||input.durationSeconds>(input.mediaDuration?input.mediaDuration.targetSeconds+input.mediaDuration.totalToleranceSeconds+0.05:180)||input.bytes.length>300*1024*1024)throw new Error('成片筛查输入超出预算');
  const directory=await mkdtemp(join(tmpdir(),'longdao-output-screen-'));
  try {
    const path=join(directory,'output.mp4');await writeFile(path,input.bytes);
    const media=await inspectMedia(path,true,input.signal),video=media.streams.find(stream=>stream.codec_type==='video');
    if(!video||video.width!==input.width||video.height!==input.height||Math.abs(media.duration-input.durationSeconds)>.5)throw new Error('成片筛查尺寸或时长不符合执行计划');
    const common=['-v','error','-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,'-i',path];
    const pixels=await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',[...common,'-map','0:v:0','-an','-vf','fps=2,scale=128:72:flags=area,format=gray','-f','rawvideo','pipe:1'],directory,120000,input.signal);
    const pcm=media.streams.some(stream=>stream.codec_type==='audio')?await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',[...common,'-map','0:a:0','-vn','-ar','8000','-ac','1','-c:a','pcm_s16le','-f','s16le','pipe:1'],directory,120000,input.signal):null;
    return {...analyzeScreeningSamples({pixels,pcm,duration:media.duration,voiceExpected:input.voiceExpected,shots:input.shots}),
      sourceSha256:createHash('sha256').update(input.bytes).digest('hex'),durationSeconds:media.duration,width:video.width,height:video.height};
  }finally{await rm(directory,{recursive:true,force:true});}
}
