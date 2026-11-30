import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mediaTool,localVideoFormats } from './speech-media.js';
import type { OriginalTimeline } from './original-renderer.js';
import { HttpError } from './http.js';
import { isRecordLike } from '../workers/generation-output.js';
import { classifyQualityObservation, qualityDisposition, type QualityRequirement } from './quality-resilience.js';

export const outputReviewDimensions=['productIdentity','action','camera','geometry','captions','pace'] as const;
export type OutputReviewFrame={id:string;shotIndex:number;timestampSeconds:number;dataUrl:string;kind:'output'};
export type OutputReviewVerdict={status:'passed'|'warning'|'failed'|'uncertain';reason:string;evidenceFrameIds:string[]};
export type OutputContentReview={version:1;shots:{shotIndex:number;checks:Record<typeof outputReviewDimensions[number],OutputReviewVerdict>}[]};
export function outputReviewGroups(timeline:OriginalTimeline[]) {
  if(!timeline.length||timeline.length>45)throw new HttpError(409,'OUTPUT_REVIEW_BUDGET_INVALID');
  const groups:OriginalTimeline[][]=[];for(let i=0;i<timeline.length;i+=3)groups.push(timeline.slice(i,i+3));return groups;
}
export function outputReviewFramePlan(timeline:OriginalTimeline[]) {
  return timeline.flatMap(shot=>{
    const start=shot.frameTiming.startFrame/24,end=shot.frameTiming.endFrame/24;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start)throw new HttpError(409,'OUTPUT_REVIEW_TIMELINE_INVALID');
    return [.1,.5,.9].map((ratio,index)=>({id:'shot-'+shot.index+'-frame-'+index,shotIndex:shot.index,timestampSeconds:Number((start+(end-start)*ratio).toFixed(3))}));
  });
}
export async function extractOutputReviewFrames(bytes:Buffer,timeline:OriginalTimeline[],signal?:AbortSignal,targeted=false):Promise<OutputReviewFrame[]> {
  const directory=await mkdtemp(join(tmpdir(),'longdao-output-review-'));
  try {
    const path=join(directory,'candidate.mp4');await writeFile(path,bytes);const frames:OutputReviewFrame[]=[];
    const plan=targeted?timeline.flatMap(shot=>[.25,.6,.8].map((ratio,index)=>({id:'shot-'+shot.index+'-supplement-'+index,shotIndex:shot.index,
      timestampSeconds:Number(((shot.frameTiming.startFrame+(shot.frameTiming.endFrame-shot.frameTiming.startFrame)*ratio)/24).toFixed(3))}))):outputReviewFramePlan(timeline);
    for(const frame of plan) {
      const jpeg=await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-threads','1','-filter_threads','1','-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,
        '-ss',String(frame.timestampSeconds),'-i',path,'-map','0:v:0','-frames:v','1','-vf',targeted?"scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease":"scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease",'-q:v','3','-f','image2pipe','-vcodec','mjpeg','pipe:1'],directory,30000,signal);
      if(jpeg.length<4||jpeg.length>1024*1024||jpeg[0]!==255||jpeg[1]!==216)throw new HttpError(409,'OUTPUT_REVIEW_FRAME_INVALID');
      frames.push({...frame,kind:'output',dataUrl:'data:image/jpeg;base64,'+jpeg.toString('base64')});
    }
    return frames;
  }finally{await rm(directory,{recursive:true,force:true});}
}
export function validateOutputContentReview(value:unknown,timeline:OriginalTimeline[],frames:Pick<OutputReviewFrame,'id'|'shotIndex'>[]):OutputContentReview {
  const fail=():never=>{throw new HttpError(409,'OUTPUT_CONTENT_REVIEW_INVALID','成片复核缺少逐镜头结论或真实采样帧依据，未放行');};
  if(!isRecordLike(value)||value.version!==1||!Array.isArray(value.shots)||value.shots.length!==timeline.length)return fail();
  const seen=new Set<number>();
  const shots=value.shots.map(item=>{
    if(!isRecordLike(item)||typeof item.shotIndex!=='number'||!timeline.some(shot=>shot.index===item.shotIndex)||seen.has(item.shotIndex)||!isRecordLike(item.checks))return fail();
    seen.add(item.shotIndex);const shotIndex=item.shotIndex,checks=item.checks;
    return {shotIndex,checks:Object.fromEntries(outputReviewDimensions.map(dimension=>{
      const check=checks[dimension];
      if(!isRecordLike(check)||!['passed','warning','failed','uncertain'].includes(String(check.status))||typeof check.reason!=='string'||!check.reason.trim()||check.reason.length>800||
        !Array.isArray(check.evidenceFrameIds)||!check.evidenceFrameIds.length||check.evidenceFrameIds.length>3||check.evidenceFrameIds.some(id=>typeof id!=='string'||!frames.some(frame=>frame.id===id&&frame.shotIndex===shotIndex)))return fail();
      if(check.status==='warning'&&!['camera','pace'].includes(dimension))return fail();
      if(['action','camera'].includes(dimension)&&new Set(check.evidenceFrameIds).size<2)return fail();
      return [dimension,{status:check.status,reason:check.reason.trim(),evidenceFrameIds:[...new Set(check.evidenceFrameIds)]}];
    })) as OutputContentReview['shots'][number]['checks']};
  });
  return {version:1,shots};
}
export function decideOutputContent(reviews:OutputContentReview[],requirements?:QualityRequirement[]) {
  const issues=reviews.flatMap(review=>review.shots.flatMap(shot=>outputReviewDimensions.flatMap(dimension=>{
    const check=shot.checks[dimension];return check.status==='passed'?[]:[{shotIndex:shot.shotIndex,dimension,...check}];
  })));
  if(requirements) {
    const shots=reviews.flatMap(review=>review.shots);
    if(shots.length!==requirements.length||new Set(shots.map(shot=>shot.shotIndex)).size!==shots.length||
      requirements.some(requirement=>!shots.some(shot=>shot.shotIndex===requirement.shotIndex)))
      throw new HttpError(409,'QUALITY_REQUIREMENTS_INVALID');
    const classified=issues.map(issue=>{
      const requirement=requirements.find(item=>item.shotIndex===issue.shotIndex);
      const required=requirement?.required.includes(issue.dimension);
      const optional=requirement?.optional.includes(issue.dimension);
      if(required===optional||(!required&&!optional))throw new HttpError(409,'QUALITY_REQUIREMENTS_INVALID');
      return {...issue,code:'OUTPUT_CONTENT_'+issue.dimension.toUpperCase()+'_'+issue.status.toUpperCase(),stage:'output' as const,
        requirementId:'shot-'+issue.shotIndex+':'+issue.dimension,criticality:required?'required' as const:'optional' as const,
        policyVersion:2,...classifyQualityObservation({dimension:issue.dimension,status:issue.status as 'warning'|'failed'|'uncertain',requirement:required?'required':'optional'})};
    });
    const disposition=qualityDisposition(classified.map(issue=>issue.risk));
    return {decision:disposition==='blocked'||disposition==='recoverable'?'insufficient' as const:disposition,issues:classified};
  }
  return {decision:issues.some(issue=>issue.status==='failed'||issue.status==='uncertain')?'insufficient' as const:issues.length?'qualified-with-warnings' as const:'qualified' as const,issues};
}
