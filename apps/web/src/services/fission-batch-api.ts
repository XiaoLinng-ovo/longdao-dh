import { billingRequest } from './billing-api';
import type { ShotRetryPlan } from './generation-shot-retry';
import type { PersistedFission, RecreationPolicy, RecreationOptions } from '../app/types';
import type { StoryboardValidation } from './storyboard-validation';
import {captureRequestIdentity,type RequestIdentity} from './request-identity';

export type BatchStage = 'prepare' | 'storyboard' | 'generate' | 'retry' | 'create' | 'revise';
export type AdaptationSummary = {
  version: 1; status: 'pending' | 'needs-review' | 'current';
  coverage: { mode: 'audio-visual' | 'partial-audio' | 'visual-only' | 'no-audio' | 'unknown'; description: string; omittedSegments?: number };
  methods: Array<{ key: 'hookPattern' | 'pacing' | 'demonstration' | 'conversion'; label: string; available: boolean }>;
  replacements: Array<{ label: string; description: string }>;
  variants?:Array<{index:number;sourceDurationSeconds:number|null;targetDurationSeconds:number;coreFacts:string[];
    retainedMethods:Array<{key:string;label:string}>;omittedMethods:Array<{key:string;label:string;reason:string}>}>;
};
export type BatchTask = { id:string; stage:string; variant:number; status:string; progress:number; progressInfo?:unknown; error?:string; errorCode?:string;
  referenceCoverage?:{mode:string;omittedSegments:number}|null; missingFacts?:string[];
  contentRejection?:{taskId:string;variant:number;reason:string;upstreamCode:string;upstreamRequestId?:string};
  referenceQuality?:{policyVersion:number;status:'passed'|'warning'|'blocked';issues:string[];generationAllowed?:boolean;creativeBasis?:string};
  audioChunks?:{completed:number;total:number;completedSeconds:number;runId:string};
  visualWindows?:{completed:number;total:number;runId:string};
  narrativeFusion?:{completed:number;total:number;runId:string};
  outputQuality?:{policyVersion:1;candidates:number;qualified:number;insufficient:number;reviewCompleted:number;reviewUnknown:number;reviewMaxCalls:number|null};
  referenceAnalysis?:{status:string;basis:string;warnings:string[]} };
export type FissionBatchItem = { id:string; sourceVideoId:string; productId:string | null; position:number; count:number; revision:number;
  draftFirstVersion?:number; draftRecoveryAvailable?:boolean;
  draft:PersistedFission; state:string; completed:number; readiness:string; storyboardToken:string|null; storyboardConfirmed:boolean;
  adaptationSummary?:AdaptationSummary;
  storyboardValidation?:StoryboardValidation;
  storyboardWarnings?:Array<{variantIndex:number;message:string}>;
  storyboardPolicy?:RecreationPolicy;
  generationOptions?:RecreationOptions; storyboardOptions?:RecreationOptions;
  outputs?:Array<{id:string;taskId:string;variant:number}>;
  source?:{title:string;creatorName:string;platform:string;productName:string;available:boolean;metadata?:Record<string,unknown>}; tasks:BatchTask[] };
export type FissionBatch = { id:string; title?:string;archivedAt?:string|null;copiedFromBatchId?:string|null; status:string; paused:boolean; stopped:boolean; recreationSessionId?:string | null; planned:number; completed:number; items:FissionBatchItem[] };
export type VideoGenerationPlanSummary = { model:string; requestCount:number; totalRequestedSeconds:number; quoteStatus:'not-requested';
  variants:Array<{variantIndex:number;targetDurationSeconds:number;clips:Array<{order:number;requestedDurationSeconds:number}>}> };
export type BatchPlan = { operationId:string; stage:BatchStage; total:number; durationSeconds:number; size?:'720x1280'|'1280x720'; maxCredits:number; available:number|null; committed:boolean;
  costBreakdown?:{mode:'subscription';platformCharge:0;upstreamBilling:'enterprise-key';speechBilling:'included-quota'|'model-native-no-tts';outputReview?:{maxCalls:number;billing:'enterprise-key';priceStatus:'not-estimated';automaticVideoRegenerations:0}};
  specs:Array<{itemId:string;stage:string;variant:number;shotRetry?:ShotRetryPlan;body?:{parameters?:{recreationPolicy?:RecreationPolicy;recreationOptions?:RecreationOptions;durationSeconds?:number;size?:string;
    storyboardRepairSource?:unknown; mediaTimingPolicyVersion?:1|2;
    videoGenerationPlan?:VideoGenerationPlanSummary
  }}}>; skipped:Array<{itemId:string;reason:string;recoveryStage?:'create'}> };
const path=(id:string)=>'fission-batches/'+encodeURIComponent(id);
export function createFissionBatchClient(identity?:RequestIdentity){
  const request:typeof billingRequest=(path,body,method,options)=>{
    if(identity)captureRequestIdentity(identity);
    if(identity)return billingRequest(path,body,method,{...options,identity});
    if(options)return billingRequest(path,body,method,options);
    if(method)return billingRequest(path,body,method);
    return body===undefined?billingRequest(path):billingRequest(path,body);
  };
  return {
  create:(sourceIds:string[],requestKey:string,recreationSessionId?:string)=>request<FissionBatch>('fission-batches',{sourceIds,requestKey,recreationSessionId}),
  get:(id:string)=>request<FissionBatch>(path(id)),
  save:(id:string,item:FissionBatchItem,draft?:Partial<PersistedFission>,count?:number)=>
    request<FissionBatch>(path(id)+'/items/'+item.id,{revision:item.revision,draft,count},'PATCH',{timeoutMs:30000}),
  plan:(id:string,stage:BatchStage,itemIds:string[],requestKey:string)=>request<BatchPlan>(path(id)+'/plan',{stage,itemIds,requestKey}),
  commit:(id:string,operationId:string)=>request<FissionBatch>(path(id)+'/commit',{operationId}),
  confirmStoryboard:async(id:string,item:FissionBatchItem)=>{
    if(!item.storyboardToken)throw new Error(item.readiness||'分镜暂不可确认，请刷新后重试');
    return request<FissionBatch>(path(id)+'/confirm-storyboard',{itemId:item.id,token:item.storyboardToken});
  },
  control:(id:string,action:'pause'|'resume'|'stop'|'retry',itemIds?:string[])=>request<FissionBatch>(path(id)+'/control',{action,itemIds}),
  };
}
export const fissionBatchApi=createFissionBatchClient();
