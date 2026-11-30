import { HttpError } from './http.js';
import { isRecordLike } from '../workers/generation-output.js';
import type { CreativeMethod } from './original-plan.js';

export type NarrativeScope={id:string;start:number;end:number};
export type ReferenceNarrative={version:1;summary:string;stages:{title:string;description:string;start:number;end:number;evidenceRefs:string[]}[];
  creativeMethod:CreativeMethod;limitations:string[]};

export function planNarrativeFusion(scopes:NarrativeScope[]) {
  if(!scopes.length||scopes.length>20)throw new HttpError(409,'REFERENCE_FUSION_SCOPE_INVALID');
  const groups:NarrativeScope[][]=[];
  for(let i=0;i<scopes.length;i+=4)groups.push(scopes.slice(i,i+4));
  return {groups:groups.length>1?groups:[],maximumCalls:groups.length>1?groups.length+1:1};
}

export function validateReferenceNarrative(value:unknown,scopes:NarrativeScope[]):ReferenceNarrative {
  const fail=()=>{throw new HttpError(409,'REFERENCE_FUSION_INVALID','全片理解缺少完整时间轴、合法证据引用或创作方法，未继续生成');};
  const text=(v:unknown,max:number):string=>typeof v==='string'&&v.trim()&&v.length<=max?v.trim():fail();
  if(!isRecordLike(value)||value.version!==1||!Array.isArray(value.stages)||!value.stages.length||value.stages.length>20||!isRecordLike(value.creativeMethod))return fail();
  const byId=new Map(scopes.map(scope=>[scope.id,scope])),seen=new Set<string>();
  let cursor=scopes[0].start;
  const stages=value.stages.map(item=>{
    if(!isRecordLike(item)||typeof item.start!=='number'||typeof item.end!=='number'||!Number.isFinite(item.start)||!Number.isFinite(item.end)||
      item.start<scopes[0].start||item.end>scopes.at(-1)!.end||item.end<=item.start||item.start<cursor-.5||item.start>cursor+.5||
      !Array.isArray(item.evidenceRefs)||!item.evidenceRefs.length||item.evidenceRefs.length>20)return fail();
    const evidenceRefs=item.evidenceRefs.map(id=>{
      const scope=typeof id==='string'?byId.get(id):undefined;
      if(!scope||scope.start>=Number(item.end)||scope.end<=Number(item.start))return fail();
      seen.add(scope.id);return scope.id;
    });
    cursor=item.end;
    return {title:text(item.title,120),description:text(item.description,1200),start:item.start,end:item.end,evidenceRefs:[...new Set(evidenceRefs)]};
  });
  if(cursor<scopes.at(-1)!.end-.5||seen.size!==scopes.length)return fail();
  const method=value.creativeMethod;
  const list=(v:unknown,max:number)=>Array.isArray(v)&&v.length>0&&v.length<=max?v.map(item=>text(item,500)):fail();
  return {version:1,summary:text(value.summary,2400),stages,creativeMethod:{hookPattern:text(method.hookPattern,1200),pacing:text(method.pacing,1200),
    demonstration:text(method.demonstration,1200),conversion:text(method.conversion,1200),reusableTechniques:list(method.reusableTechniques,10),avoidCopying:list(method.avoidCopying,10)},
    limitations:list(value.limitations,10)};
}
