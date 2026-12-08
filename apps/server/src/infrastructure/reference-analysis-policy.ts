import { HttpError } from './http.js';

export const referenceAnalysisPolicy = Object.freeze({
  version: 1, pipelineVersion: 3, referenceMaxSeconds: 600, sourceMaxBytes: 262144000,
  maxDimension: 4096, decodeDurationTolerance: 1,
  audioChunkTargetSeconds: 25, audioChunkMinSeconds: 15, audioChunkHardMaxSeconds: 30,
  audioOverlapSeconds: 0.75, visualWindowTargetSeconds: 30, maxChunks: 40,
  chunkInferenceTimeoutMs: 180000, chunkQueueTimeoutMs: 120000,
  parentRunBudgetSeconds: 14400, leaseSeconds: 120,
  maxRecoveryAttempts: 2, unknownExecutionWaitSeconds: 1200,
  maxLocalAudioRepairs: 8, automaticVideoRegenerations: 0,
  outputTargetMaxSeconds: 180,
});
export type AudioChunkPlan = { key: string; start: number; end: number; inputStart: number; inputEnd: number };

export function assertStructuredGenerationPolicy(parameters:Record<string,unknown>) {
  if (parameters.draftFirstVersion !== undefined && (parameters.draftFirstVersion !== 1 || parameters.creativePolicyVersion !== 1))
    throw new HttpError(409, 'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED', '草稿优先策略版本或依赖不受支持');
  if (parameters.creativeEfficiencyVersion !== undefined && (parameters.creativeEfficiencyVersion !== 1 ||
    parameters.structuredOutputVersion !== 1 || parameters.evidenceReferenceVersion !== 1)) {
    throw new HttpError(409, 'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED', '创作优化策略版本或依赖不受支持，已停止模型调用');
  }
  if (parameters.copywritingPolicyVersion !== undefined && (parameters.copywritingPolicyVersion !== 1 ||
    ['creativePolicyVersion', 'structuredOutputVersion', 'generationContractVersion', 'evidenceReferenceVersion'].some(key => parameters[key] !== 1))) {
    throw new HttpError(409, 'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED', '文案策略版本或依赖不受支持，已停止模型调用');
  }
  if ((parameters.structuredOutputVersion !== undefined && parameters.structuredOutputVersion !== 1) ||
    ['generationContractVersion', 'evidenceReferenceVersion'].some(key => parameters[key] !== undefined &&
      (parameters[key] !== 1 || parameters.structuredOutputVersion !== 1))) {
    throw new HttpError(409, 'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED', '结构化生成策略版本或依赖不受支持，已停止模型调用');
  }
}

export function assertReferencePolicySnapshot(parameters:Record<string,unknown>) {
  assertStructuredGenerationPolicy(parameters);
  if(parameters.analysisPipelineVersion===undefined)return;
  const limits=parameters.analysisLimits;
  if(parameters.analysisPipelineVersion!==3||!limits||typeof limits!=='object'||Array.isArray(limits)||
    Object.keys(limits).length!==Object.keys(referenceAnalysisPolicy).length||
    Object.entries(referenceAnalysisPolicy).some(([key,value])=>(limits as Record<string,unknown>)[key]!==value)||
    (parameters.referenceSamplingVersion!==undefined&&parameters.referenceSamplingVersion!==1&&parameters.referenceSamplingVersion!==2)||
    (parameters.referenceMotionVersion!==undefined&&(parameters.referenceMotionVersion!==1||parameters.referenceSamplingVersion!==2||parameters.referenceModelJournalVersion!==1))||
    (parameters.referenceObservationVersion!==undefined&&(parameters.referenceObservationVersion!==1||parameters.referenceSamplingVersion!==2||parameters.referenceModelJournalVersion!==1))||
    (parameters.referenceSubtitleVersion!==undefined&&parameters.referenceSubtitleVersion!==1)||
    (parameters.directorPlanVersion!==undefined&&parameters.directorPlanVersion!==1)||
    (parameters.outputQualityPolicyVersion!==undefined&&parameters.outputQualityPolicyVersion!==1)||
    (parameters.outputCandidateLifecycleVersion!==undefined&&(parameters.outputCandidateLifecycleVersion!==1||(parameters.outputQualityPolicyVersion!==1&&parameters.draftFirstVersion!==1)))||
    (parameters.nativeSpeechRecoveryVersion!==undefined&&(parameters.nativeSpeechRecoveryVersion!==1||(parameters.outputQualityPolicyVersion!==1&&parameters.draftFirstVersion!==1)))||
    (parameters.referenceEmbeddedSubtitleVersion!==undefined&&(parameters.referenceEmbeddedSubtitleVersion!==1||parameters.referenceSubtitleVersion!==1))||
    (parameters.referenceNativeSilenceVersion!==undefined&&parameters.referenceNativeSilenceVersion!==1)||
    (parameters.referenceBoundaryRecoveryVersion!==undefined&&parameters.referenceBoundaryRecoveryVersion!==1)||
    (parameters.referenceSecondaryAsrVersion!==undefined&&parameters.referenceSecondaryAsrVersion!==1)||
    (parameters.referenceProofreadJournalVersion!==undefined&&parameters.referenceProofreadJournalVersion!==1)||
    (parameters.videoQuoteJournalVersion!==undefined&&parameters.videoQuoteJournalVersion!==1)||
    (parameters.referenceAdaptationVersion!==undefined&&(parameters.referenceAdaptationVersion!==1||parameters.creativePolicyVersion!==1||(parameters.directorPlanVersion!==1&&parameters.draftFirstVersion!==1)))||
    (parameters.scriptExpressivenessVersion!==undefined&&parameters.scriptExpressivenessVersion!==1)||
    (parameters.referenceModelJournalVersion!==undefined&&parameters.referenceModelJournalVersion!==1))
    throw new HttpError(409,'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED','参考分析策略快照缺失、被修改或版本不受支持，已停止模型调用');
}

export function validateReferenceMedia(duration: number, byteSize: number) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > referenceAnalysisPolicy.referenceMaxSeconds)
    throw new HttpError(400, 'REFERENCE_DURATION_EXCEEDED', '参考视频须在 600 秒以内，不会自动截断原片');
  if (!Number.isSafeInteger(byteSize) || byteSize <= 0 || byteSize > referenceAnalysisPolicy.sourceMaxBytes)
    throw new HttpError(400, 'REFERENCE_SIZE_EXCEEDED', '参考视频为空或超过 250MiB');
}

export function planReferenceAudio(duration: number, boundaries: number[] = []): AudioChunkPlan[] {
  validateReferenceMedia(duration, 1);
  const p = referenceAnalysisPolicy;
  const chunks: AudioChunkPlan[] = [];
  const candidates = [...new Set(boundaries.filter(t => Number.isFinite(t) && t > 0 && t < duration))].sort((a, b) => a - b);
  let start = 0;
  while (start < duration) {
    const target = Math.min(duration, start + p.audioChunkTargetSeconds);
    const nearby = candidates.filter(t => t >= start + p.audioChunkMinSeconds && t <= start + p.audioChunkHardMaxSeconds && t <= duration - 5);
    const end = duration - start <= p.audioChunkHardMaxSeconds ? duration
      : nearby.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0] ?? target;
    const round = (t: number) => Math.round(t * 1000000) / 1000000;
    chunks.push({ key: 'audio-' + chunks.length, start, end: round(end),
      inputStart: round(Math.max(0, start - p.audioOverlapSeconds)), inputEnd: round(Math.min(duration, end + p.audioOverlapSeconds)) });
    start = round(end);
    if (chunks.length > p.maxChunks) throw new HttpError(400, 'ANALYSIS_CHUNK_LIMIT', '参考解析片段数超出上限');
  }
  return chunks;
}
