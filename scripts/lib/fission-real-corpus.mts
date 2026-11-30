import {createHash} from 'node:crypto';
import {planReferenceAudio,validateReferenceMedia} from '../../apps/server/src/infrastructure/reference-analysis-policy.js';

export type SourceVideo={materialId:string;sourceProductId:string;sourceVideoId:string;assetId:string;bucket:string;objectKey:string;byteSize:string|number;declaredChecksum:string;durationSeconds:number};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function fail():never{throw new Error('FISSION_REAL_CORPUS_INVALID');}
export const durationBand=(seconds:number)=>seconds<=30?0:seconds<=60?1:seconds<=120?2:3;

export function selectRealCorpus(input:unknown,workspaceId:string,count:number):SourceVideo[]{
  if(!uuid.test(workspaceId)||!Number.isInteger(count)||count<1||count>100||!Array.isArray(input))fail();
  const ids=new Set<string>(),assets=new Set<string>(),keys=new Set<string>();
  const candidates:SourceVideo[]=[];
  for(const value of input){
    if(!value||typeof value!=='object'||Array.isArray(value))fail();
    const v=value as SourceVideo;
    if(v.assetId===null)continue;
    if(typeof v.materialId!=='string'||!uuid.test(v.materialId)||typeof v.assetId!=='string'||!uuid.test(v.assetId)||
      typeof v.sourceProductId!=='string'||!/^\d+$/.test(v.sourceProductId)||typeof v.sourceVideoId!=='string'||!/^\d+$/.test(v.sourceVideoId)||
      v.bucket!=='longdao-assets'||typeof v.objectKey!=='string'||!v.objectKey.startsWith(workspaceId+'/')||
      v.objectKey.split('/').some(p=>!p||p==='.'||p==='..')||/[\\:\x00-\x1f\x7f]/.test(v.objectKey)||
      typeof v.declaredChecksum!=='string'||! /^[a-f0-9]{64}$/.test(v.declaredChecksum)||
      !['string','number'].includes(typeof v.byteSize)||!Number.isSafeInteger(Number(v.byteSize))||Number(v.byteSize)<=0||Number(v.byteSize)>262144000||
      typeof v.durationSeconds!=='number'||!Number.isFinite(v.durationSeconds)||v.durationSeconds<=0||
      ids.has(v.materialId)||assets.has(v.assetId)||keys.has(v.objectKey))fail();
    ids.add(v.materialId);assets.add(v.assetId);keys.add(v.objectKey);candidates.push({...v});
  }
  if(candidates.length<count)fail();
  const rank=(v:SourceVideo)=>createHash('sha256').update(v.materialId).digest('hex');
  const groups=[0,1,2,3].map(b=>candidates.filter(v=>durationBand(v.durationSeconds)===b).sort((a,b)=>rank(a).localeCompare(rank(b))));
  const selected:SourceVideo[]=[],products=new Map<string,number>();
  while(selected.length<count){
    for(const group of groups){
      if(!group.length||selected.length===count)continue;
      let index=0;
      for(let i=1;i<group.length;i++)if((products.get(group[i].sourceProductId)??0)<(products.get(group[index].sourceProductId)??0))index=i;
      const [item]=group.splice(index,1);selected.push(item);products.set(item.sourceProductId,(products.get(item.sourceProductId)??0)+1);
    }
  }
  return selected;
}

export function inspectRealProbe(value:unknown,bytes:number){
  const v=value as {format?:{duration?:unknown};streams?:{codec_type?:string;width?:number;height?:number;codec_name?:string}[]};
  if(!v||!Array.isArray(v.streams))fail();
  const duration=Number(v.format?.duration),video=v.streams.find(s=>s.codec_type==='video');
  validateReferenceMedia(duration,bytes);
  if(!video||typeof video.width!=='number'||typeof video.height!=='number'||!Number.isInteger(video.width)||!Number.isInteger(video.height)||
    video.width<=0||video.height<=0||video.width>4096||video.height>4096)fail();
  const chunks=planReferenceAudio(duration);
  if(chunks[0].start!==0||Math.abs(chunks.at(-1)!.end-duration)>.000001||chunks.some((c,i)=>i>0&&c.start!==chunks[i-1].end))fail();
  return {durationSeconds:duration,width:video.width!,height:video.height!,hasAudio:v.streams.some(s=>s.codec_type==='audio'),
    subtitleTracks:v.streams.filter(s=>s.codec_type==='subtitle').map(s=>s.codec_name??'unknown'),audioChunks:chunks};
}

export function verifyDecodeProgress(progress:string,duration:number){
  if(!Number.isFinite(duration)||duration<=0||duration>600)fail();
  const values=progress.trim().split(/\r?\n/).map(line=>line.split('='));
  const times=values.filter(([key])=>key==='out_time_us').map(([,v])=>Number(v)).filter(Number.isFinite);
  const frames=values.filter(([key])=>key==='frame').map(([,v])=>Number(v)).filter(Number.isFinite);
  if(!values.some(([k,v])=>k==='progress'&&v==='end')||!times.length||!frames.length||Math.max(...frames)<=0||Math.max(...times)/1e6<duration-1)fail();
  return {decodedThroughSeconds:Math.max(...times)/1e6,decodedFrames:Math.max(...frames)};
}
