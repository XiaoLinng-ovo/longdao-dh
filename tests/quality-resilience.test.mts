import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildQualityRequirements, captureQualityResilience, validateQualityResilience, classifyQualityObservation, qualityDisposition } from '../apps/server/src/infrastructure/quality-resilience.ts';
import { decideOutputContent, outputReviewDimensions, type OutputContentReview } from '../apps/server/src/infrastructure/output-content-review.ts';

const plans = [{ shots: [{ index: 1 }, { index: 2 }] }];
const review = (): OutputContentReview => ({ version: 1, shots: plans[0].shots.map(shot => ({ shotIndex: shot.index,
  checks: Object.fromEntries(outputReviewDimensions.map(dimension => [dimension, { status: 'passed', reason: 'Fixture observation',
    evidenceFrameIds: ['shot-' + shot.index + '-frame-0', 'shot-' + shot.index + '-frame-1'] }])) as OutputContentReview['shots'][number]['checks'] })) });

test('new contracts keep facts, captions, actions and camera mandatory; reviewer cannot invent optional requirements', () => {
  const snapshot = captureQualityResilience(plans, 3);
  assert.deepEqual(snapshot.qualityRequirements.variants[0].shots[0].optional, ['pace']);
  assert.deepEqual(validateQualityResilience(snapshot, plans), snapshot);
  assert.equal(validateQualityResilience({ version: 1 }), undefined);
  for (const mutation of [
    (value: any) => { value.qualityResilienceVersion = 3; },
    (value: any) => { delete value.qualityResilienceVersion; },
    (value: any) => { value.qualityResilienceRevision = 0; },
    (value: any) => { value.qualityRequirementsSha256 = '0'.repeat(64); },
    (value: any) => { value.qualityRequirements.variants[0].shots[0].optional.push('action'); },
    (value: any) => { value.qualityRequirements.variants[0].variantIndex = 2; },
  ]) { const changed = structuredClone(snapshot); mutation(changed); assert.throws(() => validateQualityResilience(changed, plans)); }
  assert.throws(() => validateQualityResilience(snapshot, [{ shots: [{ index: 1 }] }]));
  assert.throws(() => buildQualityRequirements([{ shots: [{ index: 1 }, { index: 1 }] }]));
});

test('H/R/W/U risk decisions do not soften safety or provider unavailability as style warnings', () => {
  for (const dimension of ['productIdentity', 'geometry', 'captions'] as const) {
    assert.equal(classifyQualityObservation({ dimension, status: 'failed', requirement: 'optional' }).risk, 'H');
    assert.equal(classifyQualityObservation({ dimension, status: 'uncertain', requirement: 'optional' }).risk, 'R');
  }
  assert.equal(classifyQualityObservation({ dimension: 'pace', status: 'uncertain', requirement: 'optional' }).risk, 'W');
  assert.equal(classifyQualityObservation({ dimension: 'camera', status: 'warning', requirement: 'required' }).risk, 'W');
  assert.equal(classifyQualityObservation({ dimension: 'camera', status: 'uncertain', requirement: 'required' }).risk, 'R');
  assert.equal(classifyQualityObservation({ dimension: 'pace', status: 'uncertain', requirement: 'optional', providerUnavailable: true }).risk, 'U');
  assert.equal(qualityDisposition([]), 'qualified');
  assert.equal(qualityDisposition(['W']), 'qualified-with-warnings');
  assert.equal(qualityDisposition(['W', 'U']), 'recoverable');
  assert.equal(qualityDisposition(['R', 'H']), 'blocked');
});

test('only frozen optional pace may deliver uncertain or failed observations; legacy behavior stays strict', () => {
  const requirements = buildQualityRequirements(plans).variants[0].shots;
  for (const status of ['uncertain', 'failed', 'warning'] as const) {
    const value = review(); value.shots[0].checks.pace.status = status;
    const decision = decideOutputContent([value], requirements);
    assert.equal(decision.decision, 'qualified-with-warnings');
    assert.equal(decision.issues[0].status, status, 'raw observation must not be rewritten as passed');
    assert.equal((decision.issues[0] as any).risk, 'W');
    assert.equal(decideOutputContent([value]).decision, status === 'warning' ? 'qualified-with-warnings' : 'insufficient');
  }
  for (const dimension of outputReviewDimensions.filter(dimension => dimension !== 'pace')) {
    for (const status of ['uncertain', 'failed'] as const) {
      const value = review(); value.shots[0].checks[dimension].status = status;
      assert.equal(decideOutputContent([value], requirements).decision, 'insufficient');
    }
  }
  const mildCamera = review(); mildCamera.shots[0].checks.camera.status = 'warning';
  assert.equal(decideOutputContent([mildCamera], requirements).decision, 'qualified-with-warnings', 'new policy must not block an existing mild style warning');
  assert.throws(() => decideOutputContent([], requirements));
  const duplicate = review(); duplicate.shots[1].shotIndex = 1;
  assert.throws(() => decideOutputContent([duplicate], requirements));
});
