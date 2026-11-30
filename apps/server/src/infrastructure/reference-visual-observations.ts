import {createHash} from 'node:crypto';
import {HttpError} from './http.js';
import {isRecordLike} from '../workers/generation-output.js';
import sharp from 'sharp';

export const referenceObservationDimensions=['camera','action','performance','observedSubtitle'] as const;
export type ReferenceObservationFrame={timestampSeconds:number;imageSha256:string};
type Observation={status:'sample-supported'|'uncertain'|'not-observed';description:string;evidenceTimestamps:number[]};
type Observations=Record<typeof referenceObservationDimensions[number],Observation>;
function invalid():never{throw new HttpError(409,'REFERENCE_OBSERVATION_EVIDENCE_INVALID','动作、运镜、表演或字幕观察缺少合法的实际采样依据，未继续创作');}

export async function referenceObservationFrames(frames:{timestampSeconds:number;dataUrl:string}[]):Promise<ReferenceObservationFrame[]>{
  if(!frames.length||frames.length>180)return invalid();
  const output:ReferenceObservationFrame[]=[];
  for(const frame of frames){
    if(!Number.isFinite(frame.timestampSeconds)||frame.timestampSeconds<0||frame.dataUrl.length>3*1024*1024||!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(frame.dataUrl))return invalid();
    const bytes=Buffer.from(frame.dataUrl.slice(frame.dataUrl.indexOf(',')+1),'base64');
    if(!bytes.length||bytes.length>2*1024*1024)return invalid();
    let pixels:Buffer;
    try{pixels=await sharp(bytes,{limitInputPixels:4096*4096}).rotate().resize(64,64,{fit:'fill'}).removeAlpha().toColourspace('srgb').raw().toBuffer();}
    catch{return invalid();}
    if(pixels.length!==64*64*3)return invalid();
    output.push({timestampSeconds:frame.timestampSeconds,imageSha256:createHash('sha256').update(pixels).digest('hex')});
  }
  return output;
}

/** References establish which discrete samples support a claim, not whether its semantics are true. */
export function validateReferenceObservations(shots:Record<string,unknown>[],frames:ReferenceObservationFrame[]){
  if(!shots.length||shots.length>320||!frames.length||frames.length>180)return invalid();
  const byTime=new Map<number,ReferenceObservationFrame>();
  for(const frame of frames){
    if(!Number.isFinite(frame.timestampSeconds)||frame.timestampSeconds<0||!(/^[a-f0-9]{64}$/.test(frame.imageSha256))||byTime.has(frame.timestampSeconds))return invalid();
    byTime.set(frame.timestampSeconds,frame);
  }
  return shots.map(shot=>{
    if(typeof shot.sourceStartSeconds!=='number'||typeof shot.sourceEndSeconds!=='number'||!Number.isFinite(shot.sourceStartSeconds)||!Number.isFinite(shot.sourceEndSeconds)||
      shot.sourceStartSeconds<0||shot.sourceEndSeconds<=shot.sourceStartSeconds||!isRecordLike(shot.visualObservations))return invalid();
    const raw=shot.visualObservations;
    const observations=Object.fromEntries(referenceObservationDimensions.map(dimension=>{
      const observation=raw[dimension];
      if(!isRecordLike(observation)||typeof observation.status!=='string'||!['sample-supported','uncertain','not-observed'].includes(observation.status)||typeof observation.description!=='string'||!observation.description.trim()||observation.description.length>800||
        !Array.isArray(observation.evidenceTimestamps)||observation.evidenceTimestamps.length>9)return invalid();
      const times:number[]=observation.evidenceTimestamps.map(time=>{
        if(typeof time!=='number'||!byTime.has(time)||time<Number(shot.sourceStartSeconds)||time>=Number(shot.sourceEndSeconds))return invalid();return time;
      });
      if(new Set(times).size!==times.length)return invalid();
      if(observation.status==='sample-supported'){
        const minimum=dimension==='camera'||dimension==='action'?2:1;
        if(times.length<minimum||new Set(times.map(time=>byTime.get(time)!.imageSha256)).size<minimum)return invalid();
      }
      return [dimension,{status:observation.status,description:observation.description.trim(),evidenceTimestamps:[...times].sort((a,b)=>a-b)}];
    })) as Observations;
    const text=Object.fromEntries(referenceObservationDimensions.map(dimension=>{
      const observation=observations[dimension];
      const label=observation.status==='sample-supported'?(dimension==='camera'||dimension==='action'?'采样变化推断，非连续验证':'采样可见'):
        observation.status==='uncertain'?'未确认':'采样未观察到，不代表原片不存在';
      return [dimension,label+'：'+observation.description];
    }));
    return {...shot,...text,evidenceTimestamps:[...new Set(referenceObservationDimensions.flatMap(dimension=>observations[dimension].evidenceTimestamps))].sort((a,b)=>a-b),visualObservations:observations};
  });
}

export function validateSavedReferenceObservations(understanding:unknown,sourceFrames:unknown){
  if(!isRecordLike(understanding)||!Array.isArray(understanding.shots)||understanding.shots.some(shot=>!isRecordLike(shot))||
    !isRecordLike(understanding.visualObservationEvidence)||!Array.isArray(sourceFrames))return invalid();
  const proof=understanding.visualObservationEvidence;
  if(proof.version!==1||proof.frameIdentity!=='decoded-rgb-64x64-sha256'||proof.continuousMotionObserved!==false||!Array.isArray(proof.frames)||proof.frames.length!==sourceFrames.length)return invalid();
  const frames=proof.frames.map((frame,index)=>{
    const source=sourceFrames[index];
    if(!isRecordLike(frame)||!isRecordLike(source)||frame.timestampSeconds!==source.timestampSeconds||typeof frame.timestampSeconds!=='number'||typeof frame.imageSha256!=='string')return invalid();
    return {timestampSeconds:frame.timestampSeconds,imageSha256:frame.imageSha256};
  });
  return validateReferenceObservations(understanding.shots as Record<string,unknown>[],frames);
}
