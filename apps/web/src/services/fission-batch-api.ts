import { billingRequest } from './billing-api';
import type { PersistedFission } from '../app/types';

export type BatchStage = 'prepare' | 'storyboard' | 'generate' | 'retry' | 'create';
export type BatchTask = { id:string; stage:string; variant:number; status:string; progress:number; progressInfo?:unknown; error?:string; errorCode?:string;
  referenceCoverage?:{mode:string;omittedSegments:number}|null; missingFacts?:string[] };
export type FissionBatchItem = { id:string; sourceVideoId:string; productId:string | null; position:number; count:number; revision:number;
  draft:PersistedFission; state:string; completed:number; readiness:string; storyboardToken:string|null; storyboardConfirmed:boolean;
  outputs?:Array<{id:string;taskId:string;variant:number}>;
  source?:{title:string;creatorName:string;platform:string;productName:string;available:boolean;metadata?:Record<string,unknown>}; tasks:BatchTask[] };
export type FissionBatch = { id:string; title?:string;archivedAt?:string|null;copiedFromBatchId?:string|null; status:string; paused:boolean; stopped:boolean; recreationSessionId?:string | null; planned:number; completed:number; items:FissionBatchItem[] };
export type BatchPlan = { operationId:string; stage:BatchStage; total:number; durationSeconds:number; size?:'720x1280'|'1280x720'; maxCredits:number; available:number|null; committed:boolean;
  specs:Array<{itemId:string;stage:string;variant:number}>; skipped:Array<{itemId:string;reason:string}> };
const path=(id:string)=>'fission-batches/'+encodeURIComponent(id);
export const fissionBatchApi = {
  restore:(sourceIds:string[],requestKey:string,legacy?:PersistedFission,legacyCount?:number,newBatch=false,recreationSessionId?:string)=>billingRequest<FissionBatch>('fission-batches',{sourceIds,requestKey,legacy,legacyCount,newBatch,recreationSessionId}),
  get:(id:string)=>billingRequest<FissionBatch>(path(id)),
  save:(id:string,item:FissionBatchItem,draft?:Partial<PersistedFission>,count?:number)=>
    billingRequest<FissionBatch>(path(id)+'/items/'+item.id,{revision:item.revision,draft,count},'PATCH'),
  plan:(id:string,stage:BatchStage,itemIds:string[],requestKey:string)=>billingRequest<BatchPlan>(path(id)+'/plan',{stage,itemIds,requestKey}),
  commit:(id:string,operationId:string)=>billingRequest<FissionBatch>(path(id)+'/commit',{operationId}),
  confirmStoryboard:(id:string,item:FissionBatchItem)=>billingRequest<FissionBatch>(path(id)+'/confirm-storyboard',{itemId:item.id,token:item.storyboardToken}),
  control:(id:string,action:'pause'|'resume'|'stop'|'retry',itemIds?:string[])=>billingRequest<FissionBatch>(path(id)+'/control',{action,itemIds}),
};
