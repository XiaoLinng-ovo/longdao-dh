import { isDeepStrictEqual } from 'node:util';
import { HttpError } from './http.js';

export type OutputRecoveryPolicy = { version: 1; maxSupplementalCalls: 3; maxRoundsPerShot: 1;
  maxTotalReviewCalls: number; deadlineSeconds: 1800; evidenceMode: 'targeted-stills'; maxLocalAudioRepairs: 1 };
export function captureOutputRecoveryPolicy(normalCalls: number): OutputRecoveryPolicy {
  if (!Number.isInteger(normalCalls) || normalCalls < 1 || normalCalls > 15) throw new HttpError(409, 'OUTPUT_RECOVERY_POLICY_INVALID');
  return { version: 1, maxSupplementalCalls: 3, maxRoundsPerShot: 1, maxTotalReviewCalls: normalCalls + 3,
    deadlineSeconds: 1800, evidenceMode: 'targeted-stills', maxLocalAudioRepairs: 1 };
}
export function validateOutputRecoveryPolicy(policy: Record<string, unknown>): OutputRecoveryPolicy | undefined {
  if (policy.outputRecoveryPolicy === undefined) return undefined;
  if (policy.qualityResilienceVersion !== 2 || !isDeepStrictEqual(policy.outputRecoveryPolicy, captureOutputRecoveryPolicy(Number(policy.maxReviewCalls))))
    throw new HttpError(409, 'OUTPUT_RECOVERY_POLICY_INVALID');
  return policy.outputRecoveryPolicy as OutputRecoveryPolicy;
}
