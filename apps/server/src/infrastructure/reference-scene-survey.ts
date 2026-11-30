import { mediaTool,localVideoFormats } from './speech-media.js';
import { planReferenceVisuals,type VisualWindow } from './reference-visual-policy.js';
import { validateReferenceMedia } from './reference-analysis-policy.js';

export type SceneBoundary={time:number;score:number};
export type ReferenceSceneSurvey={version:2;method:'ffmpeg-scdet-4fps';threshold:10;processedSeconds:number;sourceSha256:string;boundaries:SceneBoundary[]};

export function validateReferenceSceneSurvey(value:unknown,duration:number,sourceSha256:string):ReferenceSceneSurvey{
  if(!value||typeof value!=='object'||!('version' in value)||value.version!==2||!('method' in value)||value.method!=='ffmpeg-scdet-4fps'||
    !('threshold' in value)||value.threshold!==10||!('sourceSha256' in value)||value.sourceSha256!==sourceSha256||!('processedSeconds' in value)||
    typeof value.processedSeconds!=='number'||!Number.isFinite(value.processedSeconds)||value.processedSeconds<duration-.3||value.processedSeconds>duration+.5||!('boundaries' in value))throw new Error('场景扫描检查点与源文件或处理范围不一致');
  return {version:2,method:'ffmpeg-scdet-4fps',threshold:10,processedSeconds:value.processedSeconds,sourceSha256,boundaries:validateSceneBoundaries(value.boundaries,duration)};
}

export function validateSceneBoundaries(value:unknown,duration:number):SceneBoundary[]{
  if(!Array.isArray(value)||value.length>2400)throw new Error('场景变化证据超过预算或格式无效');
  let previous=-1;
  return value.map(item=>{
    if(!item||typeof item!=='object'||typeof item.time!=='number'||!Number.isFinite(item.time)||item.time<0||item.time>=duration||item.time<=previous||
      typeof item.score!=='number'||!Number.isFinite(item.score)||item.score<0||item.score>100)throw new Error('场景变化时间或分数无效');
    previous=item.time;return {time:item.time,score:item.score};
  });
}

/** Pixel scene changes guide where to look; they do not prove camera movement or an action. */
export function planAdaptiveReferenceVisuals(duration:number,boundaries:SceneBoundary[]):VisualWindow[]{
  validateSceneBoundaries(boundaries,duration);
  return planReferenceVisuals(duration).map(window=>{
    const local=boundaries.filter(cut=>cut.time>=window.start&&cut.time<window.end);
    if(!local.length)return window;
    const selected:SceneBoundary[]=[];
    for(const cut of [...local].sort((a,b)=>b.score-a.score||a.time-b.time)){
      if(selected.every(other=>Math.abs(other.time-cut.time)>=.8))selected.push(cut);
      if(selected.length===3)break;
    }
    const length=window.end-window.start,margin=Math.min(.1,length/4),last=window.end-margin;
    const points=new Set<number>();
    const add=(time:number)=>points.add(Math.round(Math.max(window.start,Math.min(last,time))*1000)/1000);
    add(window.start);add(last);
    for(const cut of selected){add(cut.time-.2);add(cut.time+.2);}
    while(points.size<9){
      const ordered=[...points].sort((a,b)=>a-b);
      const gaps=ordered.slice(1).map((end,index)=>({start:ordered[index],end})).sort((a,b)=>(b.end-b.start)-(a.end-a.start));
      if(!gaps.length||gaps[0].end-gaps[0].start<.004)break;
      add((gaps[0].start+gaps[0].end)/2);
    }
    return {...window,timestamps:[...points].filter(time=>time<window.end).sort((a,b)=>a-b)};
  });
}

export async function surveyReferenceScenes(path:string,duration:number):Promise<Omit<ReferenceSceneSurvey,'sourceSha256'>>{
  validateReferenceMedia(duration,1);
  const result=await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-threads','1','-filter_threads','1','-protocol_whitelist','file,pipe',
    '-format_whitelist',localVideoFormats,'-max_pixels',String(4096*4096),'-i',path,'-map','0:v:0','-an',
    '-vf','fps=4,scale=160:-2,scdet=threshold=10,metadata=mode=print:file=-','-progress','pipe:1','-f','null','-'],undefined,120000);
  const cuts=new Map<number,number>();let score=0,processedSeconds=0,finished=false;
  for(const line of result.toString('utf8').split(/\r?\n/)){
    const separator=line.indexOf('=');if(separator<0)continue;
    const key=line.slice(0,separator),value=line.slice(separator+1);
    if(key==='lavfi.scd.score')score=Number(value);
    if(key==='lavfi.scd.time'){const time=Number(value);if(time<duration)cuts.set(time,Math.max(cuts.get(time)??0,score));}
    if(key==='out_time_us')processedSeconds=Math.max(processedSeconds,Number(value)/1000000||0);
    if(key==='progress'&&value==='end')finished=true;
  }
  if(!finished||processedSeconds<duration-.3)throw new Error('场景变化扫描未到达片尾，未按完整覆盖继续分析');
  const boundaries=validateSceneBoundaries([...cuts].map(([time,score])=>({time,score})).sort((a,b)=>a.time-b.time),duration);
  return {version:2,method:'ffmpeg-scdet-4fps',threshold:10,processedSeconds,boundaries};
}
