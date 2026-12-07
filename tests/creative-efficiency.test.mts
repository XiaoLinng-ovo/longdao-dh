import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactCreativePlan } from '../apps/server/src/infrastructure/creative-efficiency.ts';
import { auditEvidenceCatalog, resolveAuditEvidence } from '../apps/server/src/infrastructure/audit-evidence-catalog.ts';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import { creativeRequestLimitsFor } from '../apps/server/src/modules/creative-request-journal.ts';
import { structuredGenerationDiagnostics } from '../apps/server/src/modules/structured-generation-diagnostics.ts';
import { referenceCreativeSnapshot } from '../apps/server/src/modules/reference-analysis-rollout.ts';
import { assertStructuredGenerationPolicy } from '../apps/server/src/infrastructure/reference-analysis-policy.ts';
import { originalPrompt, validateOriginalPlan, type OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { recordCopywritingReview } from '../apps/server/src/infrastructure/copywriting-policy.ts';
import { creativeAuditDimensions } from '../apps/server/src/infrastructure/fission-audit-contract.ts';

const brief = { name: 'cup', facts: ['500ml'], appearance: 'as pictured', imageAssetIds: [], prohibitedClaims: '' };
const parameters = { productBrief: brief, creativeMethod: { hookPattern: 'show', pacing: 'fast', demonstration: 'detail', conversion: 'view', reusableTechniques: ['detail'], avoidCopying: ['identity'] }, durationSeconds: 30 };
const input = { workspaceId: 'fixture', taskId: 'fixture', taskType: 'storyboard', inputReferences: {}, parameters };
const image = fissionImageEvidence([{ bytes: Buffer.from('offline fixture'), mimeType: 'image/jpeg' }]);
function plan() { return validateOriginalPlan(JSON.parse(originalPrompt('storyboard', parameters).userPrompt).requiredOutput, brief); }
const options = { structuredOutputVersion: 1, evidenceReferenceVersion: 1, creativeEfficiencyVersion: 1 };

test('audit projection removes repeated compiler context without truncating long scripts or mutating the source', () => {
  const value = plan(), before = structuredClone(value);
  const projected = compactCreativePlan(value);
  assert.equal(projected.shots.length, value.shots.length);
  assert.ok(JSON.stringify(projected).length < JSON.stringify(value).length * .8);
  for (const [index, shot] of projected.shots.entries()) {
    assert.equal(shot.voiceover, value.shots[index].voiceover);
    assert.equal(shot.visual, value.shots[index].visual);
    assert.equal('productionContext' in shot, false);
  }
  assert.deepEqual(value, before);
  const authored = { ...value, shots: [{ ...value.shots[0], videoPrompt: 'unsupported claim must remain auditable' }] };
  assert.equal(compactCreativePlan(authored).shots[0].videoPrompt, authored.shots[0].videoPrompt);
});

test('an invalid extra advisory reference does not invalidate grounded evidence, but all-invalid still fails', () => {
  const value = plan(), catalog = auditEvidenceCatalog(value, 'fixture', true);
  const valid = catalog.entries[0].id;
  assert.ok(valid.length < 40);
  const data = { creativeReview: { hook: { evidence: [valid, 'invented'] } } };
  assert.equal(resolveAuditEvidence(data, catalog).issues.length, 1);
  assert.deepEqual(resolveAuditEvidence(data, catalog, true).issues, []);
  assert.deepEqual((resolveAuditEvidence(data, catalog, true).output as any).creativeReview.hook.evidence, [catalog.entries[0].quote]);
  assert.equal(resolveAuditEvidence({ creativeReview: { hook: { evidence: ['invented'] } } }, catalog, true).issues.length, 1);
  assert.equal(resolveAuditEvidence(data, auditEvidenceCatalog(value, 'different task', true), true).issues.length, 2);
});

test('missing objective evidence stops after one informative audit, even with a malformed optional quote', async () => {
  let calls = 0;
  const provider = { generate: async () => { calls++; return { status: 'succeeded', outputReferences: { structured: {
    approved: false, repairAction: 'needs-input', issues: ['EO灭菌缺少工艺依据'], warnings: [], contentReview: null,
    creativeReview: Object.fromEntries(creativeAuditDimensions.map(key => [key, { passed: false, reason: '需要资料', evidence: ['invented'] }])),
  } } }; } };
  await assert.rejects(auditFissionFacts(provider as any, input, brief, plan(), [], image, { ...options, creativeReview: true }), error => {
    assert.equal((error as any).code, 'FISSION_PRODUCT_EVIDENCE_REQUIRED');
    assert.match(String(error), /EO灭菌/); return true;
  });
  assert.equal(calls, 1);
});

test('compact audit request carries all shot claims, no duplicate schema and preserves original plan', async () => {
  const value = plan(), before = structuredClone(value);
  let calls = 0;
  const provider = { generate: async (request: any) => {
    calls++;
    const data = JSON.parse(request.parameters.userPrompt);
    assert.equal(data.plan.shots.length, value.shots.length);
    assert.equal(data.plan.shots[0].voiceover, value.shots[0].voiceover);
    assert.equal(data.plan.shots[0].productionContext, undefined);
    assert.equal(data.outputContract, undefined);
    assert.ok(request.parameters.outputContract);
    return { status: 'succeeded', outputReferences: { structured: { approved: true, repairAction: 'none', issues: [], warnings: [], contentReview: { requiredFit: true, actionFeasible: true, narrativeComplete: true, readable: true, planConsistent: true } } } };
  } };
  await auditFissionFacts(provider as any, input, brief, value, [], image, options);
  assert.equal(calls, 1); assert.deepEqual(value, before);
});

test('advisory copywriting issues return an audited long script without whole-script regeneration', async () => {
  let scripts = 0, audits = 0;
  const value = plan();
  const provider = { generate: async () => { scripts++; return { status: 'succeeded', outputReferences: { structured: value } }; } };
  const result = await generateOriginalPlans(provider as any, { ...input, parameters: { ...parameters, ...options } }, 1, [], undefined, undefined, async value => {
    audits++;
    const reviewed = value as OriginalPlan;
    recordCopywritingReview(reviewed, Object.fromEntries(creativeAuditDimensions.map(key => [key, { passed: false, reason: '可选润色', evidence: [reviewed.shots[0].voiceover] }])));
    reviewed.claimWarnings = ['创意建议：可选润色'];
    return reviewed;
  });
  assert.equal(result.status, 'succeeded'); assert.equal(scripts, 1); assert.equal(audits, 1);
  assert.equal((result.outputReferences!.structured as OriginalPlan).shots.length, value.shots.length);
});

test('audit repair budgets compose across script candidates while legacy tasks keep original limits', () => {
  assert.deepEqual(creativeRequestLimitsFor({}), { concept: 1, script: 3, audit: 3 });
  assert.deepEqual(creativeRequestLimitsFor({ creativeEfficiencyVersion: 1 }), { concept: 1, script: 3, audit: 9 });
  const report = structuredGenerationDiagnostics([{ variant: 1, stage: 'audit', status: 'succeeded', errorCode: null, issues: [] }], true, 0, undefined, { creativeEfficiencyVersion: 1 });
  assert.equal(report.stages[0].limit, 9);
  assertStructuredGenerationPolicy({ ...options });
  assert.throws(() => assertStructuredGenerationPolicy({ ...options, creativeEfficiencyVersion: 2 }));
  assert.throws(() => assertStructuredGenerationPolicy({ creativeEfficiencyVersion: 1 }));
  assert.equal(referenceCreativeSnapshot().creativeEfficiencyVersion, 1);
});
