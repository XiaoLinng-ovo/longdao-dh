import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mediaTool,localVideoFormats} from './speech-media.js';
import {validateReferenceMedia} from './reference-analysis-policy.js';
import {planAdaptiveReferenceVisuals,validateSceneBoundaries,type SceneBoundary} from './reference-scene-survey.js';

const fps=8,size=256,maxFrames=4801,maxVectors=128;
export type MotionFrame={index:number;vectors:{dx:number;dy:number;x:number;y:number;size:number;contrast:number;match:number}[]};
export type MotionBin={start:number;end:number;pairs:number;trackedPairs:number;untrackablePairs:number;transitionPairs:number;medianDisplacement:number;p90Displacement:number;peakAt:number|null};
export type ReferenceMotionSurvey={version:1;method:'libvidstab-local-motion-8fps';sampleRate:8;measurementSize:256;sourceSha256:string;processedSeconds:number;frames:number;bins:MotionBin[]};
const invalid=()=>new Error('连续运动测量不完整、格式不支持或与源文件不一致，未按完整理解继续调用模型');

/** VID.STAB v1 is a bounded local tool output, not an instruction or a semantic camera label. */
export function parseReferenceMotionFrames(text:string):MotionFrame[]{
  if(Buffer.byteLength(text)>20*1024*1024)throw invalid();
  const lines=text.split(/\r?\n/);if(lines[0]!=='VID.STAB 1')throw invalid();
  const frames:MotionFrame[]=[];
  for(const line of lines.slice(1)){
    if(!line||line.startsWith('#'))continue;
    const frame=/^Frame ([1-9][0-9]*) \(List ([0-9]+) \[(.*)\]\)$/.exec(line);if(!frame)throw invalid();
    const index=Number(frame[1]),count=Number(frame[2]);if(index!==frames.length+1||index>maxFrames||count>maxVectors)throw invalid();
    const items=frame[3]?frame[3].split(','):[];if(items.length!==count)throw invalid();
    const vectors=items.map(item=>{
      const tuple=/^\(LM ([-0-9.]+) ([-0-9.]+) ([0-9]+) ([0-9]+) ([0-9]+) ([0-9.]+) ([0-9.]+)\)$/.exec(item);if(!tuple)throw invalid();
      const [dx,dy,x,y,fieldSize,contrast,match]=tuple.slice(1).map(Number);
      if(![dx,dy,x,y,fieldSize,contrast,match].every(Number.isFinite)||Math.abs(dx)>size||Math.abs(dy)>size||x<0||x>size||y<0||y>size||fieldSize<1||fieldSize>size||contrast<0||contrast>1||match<0||match>255)throw invalid();
      return {dx,dy,x,y,size:fieldSize,contrast,match};
    });
    frames.push({index,vectors});
  }
  if(!frames.length)throw invalid();return frames;
}

const round=(value:number)=>Math.round(value*1e6)/1e6;
const percentile=(values:number[],ratio:number)=>values.length?[...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor((values.length-1)*ratio))]:0;
export function summarizeReferenceMotion(frames:MotionFrame[],duration:number,boundaries:SceneBoundary[]):MotionBin[]{
  validateReferenceMedia(duration,1);validateSceneBoundaries(boundaries,duration);
  if(frames.length<Math.max(1,Math.floor(duration*fps))||frames.length>Math.ceil(duration*fps)+1||frames.some((frame,index)=>frame.index!==index+1))throw invalid();
  return Array.from({length:Math.ceil(duration)},(_,second)=>{
    const start=second,end=Math.min(duration,second+1),local=frames.filter(frame=>frame.index>1&&(frame.index-1)/fps>=start&&(frame.index-1)/fps<end);
    const samples:{at:number;strength:number}[]=[];let transitionPairs=0,untrackablePairs=0;
    for(const frame of local){
      const at=(frame.index-1)/fps;
      if(boundaries.some(cut=>cut.time>=at-1/fps-.25&&cut.time<=at+.25)){transitionPairs++;continue;}
      const vectors=frame.vectors.filter(vector=>vector.contrast>=.25&&vector.match<=20);
      if(vectors.length<4){untrackablePairs++;continue;}
      samples.push({at,strength:percentile(vectors.map(vector=>Math.hypot(vector.dx,vector.dy)/size),.5)});
    }
    const peak=[...samples].sort((a,b)=>b.strength-a.strength||a.at-b.at)[0];
    return {start,end,pairs:local.length,trackedPairs:samples.length,untrackablePairs,transitionPairs,medianDisplacement:round(percentile(samples.map(sample=>sample.strength),.5)),p90Displacement:round(percentile(samples.map(sample=>sample.strength),.9)),peakAt:peak?.at??null};
  });
}

export function validateReferenceMotionSurvey(value:unknown,duration:number,sourceSha256:string):ReferenceMotionSurvey{
  validateReferenceMedia(duration,1);if(!/^[a-f0-9]{64}$/.test(sourceSha256))throw invalid();
  const v=value as ReferenceMotionSurvey;
  if(!v||v.version!==1||v.method!=='libvidstab-local-motion-8fps'||v.sampleRate!==fps||v.measurementSize!==size||v.sourceSha256!==sourceSha256||!Number.isFinite(v.processedSeconds)||v.processedSeconds<duration-.125||v.processedSeconds>duration+.25||!Number.isInteger(v.frames)||v.frames<Math.max(1,Math.floor(duration*fps))||v.frames>Math.ceil(duration*fps)+1||!Array.isArray(v.bins)||v.bins.length!==Math.ceil(duration))throw invalid();
  let pairs=0;
  for(const [index,bin]of v.bins.entries()){
    if(!bin||bin.start!==index||bin.end!==Math.min(duration,index+1)||!['pairs','trackedPairs','untrackablePairs','transitionPairs'].every(key=>Number.isInteger(bin[key as keyof MotionBin])&&Number(bin[key as keyof MotionBin])>=0&&Number(bin[key as keyof MotionBin])<=fps)||bin.pairs!==bin.trackedPairs+bin.untrackablePairs+bin.transitionPairs||!Number.isFinite(bin.medianDisplacement)||!Number.isFinite(bin.p90Displacement)||bin.medianDisplacement<0||bin.p90Displacement<bin.medianDisplacement||bin.p90Displacement>Math.SQRT2||((bin.peakAt===null)!==(bin.trackedPairs===0))||(bin.peakAt!==null&&(!Number.isFinite(bin.peakAt)||bin.peakAt<bin.start||bin.peakAt>=bin.end)))throw invalid();
    pairs+=bin.pairs;
  }
  if(pairs!==Math.min(v.frames-1,Math.ceil(duration*fps)-1))throw invalid();return v;
}

export function planMotionReferenceVisuals(duration:number,boundaries:SceneBoundary[],survey:ReferenceMotionSurvey){
  validateReferenceMotionSurvey(survey,duration,survey.sourceSha256);
  return planAdaptiveReferenceVisuals(duration,boundaries).map(window=>{
    const peaks=survey.bins.filter(bin=>bin.start<window.end&&bin.end>window.start&&bin.trackedPairs>=2&&bin.peakAt!==null&&bin.p90Displacement>=1/size).sort((a,b)=>b.p90Displacement-a.p90Displacement||a.start-b.start);
    const selected:number[]=[];
    for(const bin of peaks){if(selected.every(at=>Math.abs(at-bin.peakAt!)>=Math.min(4,(window.end-window.start)/3)))selected.push(bin.peakAt!);if(selected.length===2)break;}
    if(!selected.length)return window;
    const last=window.end-Math.min(.4,(window.end-window.start)/4),points=new Set<number>();
    const add=(time:number)=>points.add(Math.round(Math.max(window.start,Math.min(last,time))*1000)/1000);
    add(window.start);add(last);add((window.start+window.end)/2);
    for(const at of selected){add(at-1/fps);add(at);add(at+1/fps);}
    while(points.size<9){const sorted=[...points].sort((a,b)=>a-b),gaps=sorted.slice(1).map((end,index)=>({start:sorted[index],end})).sort((a,b)=>(b.end-b.start)-(a.end-a.start));if(!gaps.length||gaps[0].end-gaps[0].start<.004)break;add((gaps[0].start+gaps[0].end)/2);}
    return {...window,timestamps:[...points].filter(time=>time<window.end).sort((a,b)=>a-b)};
  });
}

export async function surveyReferenceMotion(path:string,duration:number,sourceSha256:string,boundaries:SceneBoundary[]):Promise<ReferenceMotionSurvey>{
  validateReferenceMedia(duration,1);
  const directory=await mkdtemp(join(tmpdir(),'longdao-motion-'));
  try{
    // Preserve the final presentation tick for fractional frame rates without padding a missing tail.
    const progress=await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-threads','1','-filter_threads','1','-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,'-max_pixels',String(4096*4096),'-i',path,'-map','0:v:0','-an','-vf','setpts=PTS-STARTPTS,fps=fps=8:round=up,scale=256:256:force_original_aspect_ratio=decrease,pad=256:256:(ow-iw)/2:(oh-ih)/2,vidstabdetect=result=motion.trf:fileformat=ascii:accuracy=5:shakiness=3','-progress','pipe:1','-f','null','-'],directory,120000);
    const output=progress.toString('utf8').split(/\r?\n/),processedSeconds=Math.max(0,...output.filter(line=>line.startsWith('out_time_us=')).map(line=>Number(line.slice(12))/1e6));
    if(!output.includes('progress=end')||(await stat(join(directory,'motion.trf'))).size>20*1024*1024)throw invalid();
    const frames=parseReferenceMotionFrames(await readFile(join(directory,'motion.trf'),'utf8'));
    return validateReferenceMotionSurvey({version:1,method:'libvidstab-local-motion-8fps',sampleRate:fps,measurementSize:size,sourceSha256,processedSeconds,frames:frames.length,bins:summarizeReferenceMotion(frames,duration,boundaries)},duration,sourceSha256);
  }finally{await rm(directory,{recursive:true,force:true});}
}
