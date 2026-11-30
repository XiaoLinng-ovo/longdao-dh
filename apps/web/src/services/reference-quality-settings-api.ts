import { billingRequest } from './billing-api';
import type { RequestIdentity } from './request-identity';
export type QualityRollout={enabled:boolean;percentage:number;revision:number};
export type NativeVideoStatus='not-configured'|'disabled'|'organization-inactive'|'expired'|'enterprise-disabled'|'source-unavailable'|'source-changed'|'enterprise-changed'|'binding-changed'|'ready';
export type NativeVideoDiagnostics={version:1;generatedAt:string;workspaceId:string;status:NativeVideoStatus;enabled:boolean;revision:number;validUntil:string|null;
  protocol:'dashscope-video-url-v1';evidenceRecorded:boolean;evidenceAuthenticityVerified:false;continuousMotionVerified:false;automaticEnrollment:false;writeAvailable:boolean;
  limits:{proxyFps:8;sampleFps:2;maxClipSeconds:60;maxClipBytes:8388608}};
export type ReferenceQualitySettings={canEdit:boolean;qualityPolicyVersion:number;rollout:QualityRollout;limits:{referenceMaxSeconds:number;sourceMaxBytes:number;outputTargetMaxSeconds:number;maxLocalAudioRepairs:number;automaticVideoRegenerations:number}};
export type QualityDiagnostics={days:number;generatedAt:string;cohortTasks:number;tasksWithoutReports:number;taskStates:Array<{status:string;count:number}>;
  quality:Array<{stage:string;decision:string;count:number}>;unresolved:Array<{kind:string;count:number}>;
  recordedCosts:Array<{currency:string;amount:string;receipts:number}>;requestsWithoutCost:number;inheritedReceipts:number;costScope:'creative-and-output-review-only'|'creative-output-and-reference-review-only'|'creative-output-and-reference-model-review-only';completePipelineCost:false;automaticVideoRegenerations:number};
export const referenceQualitySettingsApi={
  get:(identity?:RequestIdentity)=>billingRequest<ReferenceQualitySettings>('fission-pipeline/analysis-policy',undefined,'GET',{identity,timeoutMs:30000}),
  save:(value:QualityRollout,identity?:RequestIdentity)=>billingRequest<QualityRollout>('fission-pipeline/analysis-policy/rollout',{enabled:value.enabled,percentage:value.percentage,expectedRevision:value.revision},'PUT',{identity,timeoutMs:30000}),
  diagnostics:(days:number,identity?:RequestIdentity)=>billingRequest<QualityDiagnostics>('fission-pipeline/analysis-policy/diagnostics?days='+days,undefined,'GET',{identity,timeoutMs:30000}),
  nativeVideo:(identity?:RequestIdentity)=>billingRequest<NativeVideoDiagnostics>('fission-pipeline/analysis-policy/native-video',undefined,'GET',{identity,timeoutMs:30000}),
};
