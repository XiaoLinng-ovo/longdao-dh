import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { HttpError } from './http.js';

export const qualityRetryPolicy = Object.freeze({ maxRetries: 2 });
export const adaptationRetryInstruction = '请严格遵守要求的固定枚举值，不要输出多余解释';

export function scriptValidationRetryFeedback(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  if (!['SCRIPT_EXPRESSIVENESS_FAILED', 'ORIGINAL_ADAPTATION_INVALID', 'ORIGINAL_PLAN_INVALID', 'FISSION_FACT_CHECK_FAILED', 'REFERENCE_ADAPTATION_INVALID', 'AI_OUTPUT_JSON_INVALID', 'AI_OUTPUT_SCHEMA_INVALID', 'AI_OUTPUT_TRUNCATED'].includes(String(error.code))) return undefined;
  const message = 'message' in error && typeof error.message === 'string' ? error.message : String(error.code);
  return error.code === 'ORIGINAL_ADAPTATION_INVALID'
    ? message + '\n' + adaptationRetryInstruction + '。method仅用hookPattern、pacing、demonstration、conversion；reason仅用time-budget、optional-expression、insufficient-evidence。只返回要求的JSON。'
    : message;
}

export const qualityDimensions = ['productIdentity', 'action', 'camera', 'geometry', 'captions', 'pace'] as const;
export type QualityDimension = typeof qualityDimensions[number];
export type QualityRequirement = { shotIndex: number; required: QualityDimension[]; optional: QualityDimension[] };
export type QualityRequirements = { version: 2; variants: { variantIndex: number; shots: QualityRequirement[] }[] };
export type QualityResilienceSnapshot = { qualityResilienceVersion: 2; qualityResilienceRevision: number;
  qualityRequirements: QualityRequirements; qualityRequirementsSha256: string };
export type QualityRisk = 'H' | 'R' | 'W' | 'U';
export type QualityDisposition = 'qualified' | 'qualified-with-warnings' | 'recoverable' | 'blocked';

const invalid = (): never => { throw new HttpError(409, 'QUALITY_REQUIREMENTS_INVALID', '质量要求快照不一致，未降低交付标准'); };
const fingerprint = (requirements: QualityRequirements) => createHash('sha256').update(JSON.stringify(requirements)).digest('hex');

export function buildQualityRequirements(plans: { shots: { index: number }[] }[]): QualityRequirements {
  if (!plans.length || plans.length > 15 || plans.some(plan => !plan.shots.length || plan.shots.length > 45)) return invalid();
  return { version: 2, variants: plans.map((plan, index) => {
    const seen = new Set<number>();
    return { variantIndex: index + 1, shots: plan.shots.map(shot => {
      if (!Number.isSafeInteger(shot.index) || shot.index < 1 || seen.has(shot.index)) return invalid();
      seen.add(shot.index);
      // Existing plans have no trusted optional-camera contract. Keep motion requirements mandatory.
      return { shotIndex: shot.index, required: qualityDimensions.filter(dimension => dimension !== 'pace'), optional: ['pace'] };
    }) };
  }) };
}

export function captureQualityResilience(plans: { shots: { index: number }[] }[], revision: number): QualityResilienceSnapshot {
  if (!Number.isSafeInteger(revision) || revision < 1) return invalid();
  const qualityRequirements = buildQualityRequirements(plans);
  return { qualityResilienceVersion: 2, qualityResilienceRevision: revision, qualityRequirements,
    qualityRequirementsSha256: fingerprint(qualityRequirements) };
}

export function validateQualityResilience(value: Record<string, unknown>, plans?: { shots: { index: number }[] }[]): QualityResilienceSnapshot | undefined {
  const keys = ['qualityResilienceVersion', 'qualityResilienceRevision', 'qualityRequirements', 'qualityRequirementsSha256'];
  if (keys.every(key => value[key] === undefined)) return undefined;
  if (value.qualityResilienceVersion !== 2 || !Number.isSafeInteger(value.qualityResilienceRevision) || Number(value.qualityResilienceRevision) < 1) return invalid();
  const requirements = value.qualityRequirements as QualityRequirements | undefined;
  if (!requirements || requirements.version !== 2 || !Array.isArray(requirements.variants)) return invalid();
  const derived = buildQualityRequirements(requirements.variants.map(variant => {
    if (!variant || !Array.isArray(variant.shots)) return invalid();
    return { shots: variant.shots.map(shot => ({ index: shot?.shotIndex })) };
  }));
  if (!isDeepStrictEqual(requirements, derived) || value.qualityRequirementsSha256 !== fingerprint(derived) ||
      (plans && !isDeepStrictEqual(requirements, buildQualityRequirements(plans)))) return invalid();
  return value as unknown as QualityResilienceSnapshot;
}

export function classifyQualityObservation(input: { dimension: QualityDimension; status: 'warning' | 'failed' | 'uncertain';
  requirement: 'required' | 'optional'; providerUnavailable?: boolean }) {
  const evidenceStatus = input.providerUnavailable ? 'provider-unavailable' as const : input.status === 'failed' ? 'confirmed-error' as const :
    input.status === 'uncertain' ? 'insufficient-evidence' as const : 'suspected' as const;
  // Optional never overrides an identity, factual-caption, or severe-geometry boundary.
  const style = input.dimension === 'pace' || input.dimension === 'camera';
  // A style warning is not a failed required motion; retain the existing nonblocking warning contract.
  const risk: QualityRisk = input.providerUnavailable ? 'U' : style && (input.status === 'warning' || input.requirement === 'optional') ? 'W' :
    input.status === 'failed' ? 'H' : 'R';
  return { risk, evidenceStatus, recoverability: risk === 'W' ? 'not-required' as const : 'bounded-recovery' as const };
}

export function qualityDisposition(risks: QualityRisk[]): QualityDisposition {
  if (risks.includes('H')) return 'blocked';
  if (risks.some(risk => risk === 'R' || risk === 'U')) return 'recoverable';
  return risks.length ? 'qualified-with-warnings' : 'qualified';
}
