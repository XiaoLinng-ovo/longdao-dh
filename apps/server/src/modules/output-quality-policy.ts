import type { ConfiguredAiProvider } from '../infrastructure/ai-providers/configured-provider.js';
import { getConfiguredAiProvider } from '../infrastructure/ai-providers/configured-provider.js';
import { HttpError } from '../infrastructure/http.js';
import { isRecordLike } from '../workers/generation-output.js';
import { captureQualityResilience, validateQualityResilience, type QualityResilienceSnapshot } from '../infrastructure/quality-resilience.js';
import { selectQualityResilience } from './quality-resilience-rollout.js';
import type { PoolClient } from 'pg';
import { captureOutputRecoveryPolicy, validateOutputRecoveryPolicy, type OutputRecoveryPolicy } from '../infrastructure/output-recovery-policy.js';

export type OutputQualityPolicy = { version:1; reviewerFingerprint:string; reviewerModel:string; maxReviewCalls:number; maxAutomaticVideoRegenerations:0; outputRecoveryPolicy?: OutputRecoveryPolicy } & Partial<QualityResilienceSnapshot>;
export function outputReviewCallBudget(plans:{shots:unknown[]}[]) {
  const calls=plans.reduce((sum,plan)=>sum+Math.ceil(plan.shots.length/3),0);
  if(!plans.length||plans.some(plan=>!plan.shots.length||plan.shots.length>45)||calls<1||calls>15)
    throw new HttpError(409,'OUTPUT_REVIEW_BUDGET_INVALID','本任务成片复核最多15组，请减少版本或镜头数量后重新确认；未提交视频生成');
  return calls;
}
export async function captureOutputQualityPolicy(plans:{shots:unknown[]}[],workspaceId:string,identity?:string,client?:PoolClient):Promise<OutputQualityPolicy> {
  const maxReviewCalls=outputReviewCallBudget(plans);
  const reviewer=await getConfiguredAiProvider(workspaceId,'video_analysis');
  if(!reviewer)throw new HttpError(409,'OUTPUT_REVIEW_CONFIG_REQUIRED');
  const revision=await selectQualityResilience(workspaceId,identity,client);
  const resilience=revision===undefined?undefined:captureQualityResilience(plans as {shots:{index:number}[]}[],revision);
  return {version:1,reviewerFingerprint:reviewer.cacheFingerprint,reviewerModel:reviewer.model,maxReviewCalls,maxAutomaticVideoRegenerations:0,...resilience,
    ...(resilience?{outputRecoveryPolicy:captureOutputRecoveryPolicy(maxReviewCalls)}:{})};
}
export async function requireOutputReviewer(workspaceId:string,value:unknown,plans:{shots:unknown[]}[],beforeRequest:()=>Promise<void>):Promise<{reviewer:ConfiguredAiProvider;policy:OutputQualityPolicy}> {
  const calls=outputReviewCallBudget(plans);
  if(!isRecordLike(value)||value.version!==1||value.maxReviewCalls!==calls||value.maxAutomaticVideoRegenerations!==0||
    typeof value.reviewerFingerprint!=='string'||typeof value.reviewerModel!=='string')throw new HttpError(409,'OUTPUT_REVIEW_POLICY_INVALID');
  const policy=value as OutputQualityPolicy;
  validateQualityResilience(value,plans as {shots:{index:number}[]}[]);
  validateOutputRecoveryPolicy(value);
  const reviewer=await getConfiguredAiProvider(workspaceId,'video_analysis',beforeRequest);
  if(!reviewer||reviewer.cacheFingerprint!==policy.reviewerFingerprint||reviewer.model!==policy.reviewerModel)
    throw new HttpError(409,'OUTPUT_REVIEW_CONFIG_CHANGED','成片复核模型配置变化，未继续提交新镜头或追加复核费用');
  return {reviewer,policy};
}
