import type { VideoMaterial } from '../features/workspace/types';

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function hasSampledReviews(value: unknown, resilient = false, supplementalShots = new Set<number>()): boolean {
  if (!Array.isArray(value) || !value.length || value.length > 15) return false;
  const seen = new Set<number>();
  return value.every(review => record(review) && review.version === 1 && Array.isArray(review.shots) && review.shots.length > 0 && review.shots.length <= 3 && review.shots.every((shot: unknown) => {
    if (!record(shot) || typeof shot.shotIndex !== 'number' || !Number.isSafeInteger(shot.shotIndex) || shot.shotIndex < 1 || seen.has(shot.shotIndex) || !record(shot.checks)) return false;
    seen.add(shot.shotIndex);
    return ['productIdentity', 'action', 'camera', 'geometry', 'captions', 'pace'].every(dimension => {
      const check = (shot.checks as Record<string, unknown>)[dimension];
      return record(check) && (check.status === 'passed' || (check.status === 'warning' && ['camera', 'pace'].includes(dimension)) ||
        (resilient && dimension === 'pace' && ['failed', 'uncertain'].includes(String(check.status)))) &&
        typeof check.reason === 'string' && check.reason.trim().length > 0 && check.reason.length <= 800 &&
        Array.isArray(check.evidenceFrameIds) && check.evidenceFrameIds.length <= 3 &&
        new Set(check.evidenceFrameIds).size >= (['action', 'camera'].includes(dimension) ? 2 : 1) &&
        check.evidenceFrameIds.every(id => typeof id === 'string' && (new RegExp('^shot-' + shot.shotIndex + '-frame-[012]$').test(id) ||
          (supplementalShots.has(shot.shotIndex as number) && ['productIdentity','geometry','captions'].includes(dimension) && new RegExp('^shot-' + shot.shotIndex + '-supplement-[012]$').test(id))));
    });
  }));
}

export function generationBasis(metadata: Record<string, unknown>): VideoMaterial['generationBasis'] {
  if (metadata.audioSource !== 'model-native' && metadata.audioSource !== 'tts') return undefined;
  const source = metadata.storyboardProvenance;
  const provenance = source && typeof source === 'object' && !Array.isArray(source) ? source as Record<string, unknown> : {};
  const report = metadata.outputQuality;
  const review = report && typeof report === 'object' && !Array.isArray(report) ? report as Record<string, unknown> : {};
  const resilient = review.qualityResilienceVersion === 2 && record(review.qualityRequirements) && review.qualityRequirements.version === 2 &&
    typeof review.qualityRequirementsSha256 === 'string' && /^[a-f0-9]{64}$/.test(review.qualityRequirementsSha256);
  const supplementalShots = new Set<number>(resilient && Array.isArray(review.supplementalEvidence) ? review.supplementalEvidence.filter(item => record(item) &&
    ['observed','reused'].includes(String(item.status)) && Number.isSafeInteger(item.shotIndex) && typeof item.requestId === 'string').map(item => Number(item.shotIndex)) : []);
  // This is display metadata; the server's candidate/report binding remains the delivery gate.
  const sampledReview = metadata.outputQualityPolicyVersion === 1 && review.policyVersion === 1 &&
    review.decision === metadata.visualValidation && hasSampledReviews(supplementalShots.size ? review.effectiveContentReviews : review.contentReviews, resilient, supplementalShots) &&
    typeof review.mediaSha256 === 'string' && /^[a-f0-9]{64}$/.test(review.mediaSha256) &&
    typeof review.binding === 'string' && /^[a-f0-9]{64}$/.test(review.binding) && typeof review.candidateId === 'string';
  const duration = metadata.mediaDuration;
  const validClipCount = record(duration) && Number.isSafeInteger(duration.clipCount) && Number(duration.clipCount) >= 1 &&
    typeof duration.targetSeconds === 'number' && Number(duration.clipCount) <= Math.floor(duration.targetSeconds / 4);
  const validDuration = record(duration) && (duration.version === 2 || duration.version === 3 && validClipCount) &&
    typeof duration.targetSeconds === 'number' && Number.isFinite(duration.targetSeconds) && duration.targetSeconds >= 4 && duration.targetSeconds <= 180 &&
    typeof duration.measuredSeconds === 'number' && Number.isFinite(duration.measuredSeconds) &&
    duration.measuredSeconds >= duration.targetSeconds - 0.05 &&
    duration.measuredSeconds <= duration.targetSeconds + (duration.version === 3 ? Number(duration.clipCount) : Math.min(3, Math.max(1, duration.targetSeconds * 0.05))) + 0.05 &&
    Array.isArray(duration.warningCodes);
  return { audioSource: metadata.audioSource,
    ...(validDuration ? { mediaDuration: { targetSeconds: duration.targetSeconds as number, measuredSeconds: duration.measuredSeconds as number,
      adjusted: (duration.warningCodes as unknown[]).includes('MEDIA_DURATION_ADAPTED') } } : {}),
    storyboardRevision: typeof provenance.revision === 'number' && Number.isSafeInteger(provenance.revision) && provenance.revision > 0 ? provenance.revision : undefined,
    confirmedAt: typeof provenance.confirmedAt === 'string' && Number.isFinite(Date.parse(provenance.confirmedAt)) ? provenance.confirmedAt : undefined,
    scriptValidation: metadata.nativeScriptValidation === 'passed' || metadata.nativeScriptValidation === 'human-approved' || metadata.nativeScriptValidation === 'not-requested' || metadata.nativeScriptValidation === 'warning' ? metadata.nativeScriptValidation : 'unknown',
    ...(Array.isArray(metadata.nativeCheckWarnings)&&metadata.nativeCheckWarnings.length?{checkWarnings:metadata.nativeCheckWarnings.filter((item):item is {code:string;shotIndex:number;stage:string}=>
      Boolean(item)&&typeof item==='object'&&typeof item.code==='string'&&Number.isSafeInteger(item.shotIndex)&&item.shotIndex>0&&['transcription','text-inspection'].includes(item.stage))
      .map(({code,shotIndex,stage})=>({code,shotIndex,stage}))}:{}),
    ...(sampledReview && Array.isArray(review.issues) ? { qualityWarnings: review.issues.filter((issue): issue is Record<string, unknown> =>
      record(issue) && (resilient ? issue.risk === 'W' : issue.status === 'warning') &&
      Number.isSafeInteger(issue.shotIndex) && Number(issue.shotIndex) > 0 && ['camera', 'pace'].includes(String(issue.dimension)) &&
      typeof issue.reason === 'string' && issue.reason.trim().length > 0 && issue.reason.length <= 800)
      .map(issue => ({ shotIndex: Number(issue.shotIndex), dimension: String(issue.dimension), reason: String(issue.reason) })) } : {}),
    visualValidation: sampledReview && review.decision === 'qualified' ? 'sampled-qualified' :
      sampledReview && review.decision === 'qualified-with-warnings' ? 'sampled-qualified-with-warnings' : 'not-assessed' };
}

