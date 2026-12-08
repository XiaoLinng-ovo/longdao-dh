import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { referenceAnalysisPolicy } from '../infrastructure/reference-analysis-policy.js';
import { readReferenceVideoSnapshot } from './reference-video-settings.js';

// Creative rollout is independent of the optional native/reference-analysis pipeline.
// Only task creation captures this snapshot; existing task parameters are never upgraded.
export function referenceCreativeSnapshot(): Record<string, unknown> {
  return process.env.REFERENCE_ADAPTATION_ENABLED === 'false' ? {} : { referenceAdaptationVersion: 1, creativePolicyVersion: 1,
    ...(process.env.DRAFT_FIRST_ENABLED === 'false' ? { directorPlanVersion: 1, scriptExpressivenessVersion: 1 } : { draftFirstVersion: 1 }),
    ...(process.env.STRUCTURED_GENERATION_ENABLED === 'false' ? {} : { structuredOutputVersion: 1,
      ...(process.env.STRUCTURED_GENERATION_CONTRACTS_ENABLED === 'false' ? {} : { generationContractVersion: 1 }),
      ...(process.env.STRUCTURED_GENERATION_EVIDENCE_ENABLED === 'false' ? {} : { evidenceReferenceVersion: 1,
        ...(process.env.CREATIVE_EFFICIENCY_ENABLED === 'false' ? {} : { creativeEfficiencyVersion: 1 }) }),
      ...(process.env.COPYWRITING_POLICY_ENABLED === 'false' || process.env.STRUCTURED_GENERATION_CONTRACTS_ENABLED === 'false' ||
        process.env.STRUCTURED_GENERATION_EVIDENCE_ENABLED === 'false' ? {} : { copywritingPolicyVersion: 1 }) }) };
}

export function referenceRolloutSelected(workspaceId:string, identity:string, percentage:number) {
  if (!Number.isInteger(percentage) || percentage<0 || percentage>100) return false;
  const bucket = createHash('sha256').update(workspaceId+':'+identity).digest().readUInt32BE(0)%100;
  return bucket < percentage;
}

export async function readReferenceRollout(workspaceId:string, client?:PoolClient) {
  const execute = client ? client.query.bind(client) : query;
  const saved = (await execute<{enabled:boolean;percentage:number;revision:number}>(
    'SELECT enabled,percentage,revision FROM reference_analysis_rollouts WHERE workspace_id=$1',[workspaceId]))?.rows[0];
  return saved ?? {enabled:false,percentage:0,revision:0};
}

export async function referencePipelineSnapshot(workspaceId:string,identity:string,client?:PoolClient):Promise<Record<string,unknown>> {
  const rollout = await readReferenceRollout(workspaceId,client);
  if (!rollout.enabled || !referenceRolloutSelected(workspaceId,identity,rollout.percentage)) return {};
  const videoPolicy=await readReferenceVideoSnapshot(workspaceId,client,true);
  return { analysisPipelineVersion:3,analysisLimits:referenceAnalysisPolicy,analysisRolloutRevision:rollout.revision,
    ...(videoPolicy?{referenceNativeVideoVersion:1,referenceVideoSemanticPolicy:videoPolicy}:{}),
    videoQuoteJournalVersion:1,transcriptPolicyVersion:1,understandingVersion:1,creativePolicyVersion:1,...referenceCreativeSnapshot(),executionCompilerVersion:1,...(process.env.DRAFT_FIRST_ENABLED === 'false'?{directorPlanVersion:1,outputQualityPolicyVersion:1}:{}),outputCandidateLifecycleVersion:1,nativeSpeechRecoveryVersion:1,referenceSamplingVersion:2,referenceMotionVersion:1,referenceObservationVersion:1,referenceSubtitleVersion:1,referenceEmbeddedSubtitleVersion:1,referenceNativeSilenceVersion:1,referenceBoundaryRecoveryVersion:1,referenceSecondaryAsrVersion:1,referenceProofreadJournalVersion:1,referenceModelJournalVersion:1 };
}
