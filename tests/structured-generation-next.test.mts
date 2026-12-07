import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditEvidenceCatalog, resolveAuditEvidence } from '../apps/server/src/infrastructure/audit-evidence-catalog.ts';
import { creativeConceptContract, originalScriptContract } from '../apps/server/src/infrastructure/creative-output-contracts.ts';
import { originalPrompt, validateOriginalPlan, type OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { validateOutput } from '../apps/server/src/infrastructure/structured-output.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import { creativeAuditDimensions } from '../apps/server/src/infrastructure/fission-audit-contract.ts';
import { structuredGenerationDiagnostics } from '../apps/server/src/modules/structured-generation-diagnostics.ts';
import { referenceCreativeSnapshot } from '../apps/server/src/modules/reference-analysis-rollout.ts';
import { assertReferencePolicySnapshot } from '../apps/server/src/infrastructure/reference-analysis-policy.ts';
import { adaptationSubject, adaptationDimensions } from '../apps/server/src/infrastructure/reference-adaptation-plan.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';

const brief = { name: 'cup', facts: ['500ml'], appearance: 'as pictured', imageAssetIds: [], prohibitedClaims: '' };
const method = { hookPattern: 'show', pacing: 'fast', demonstration: 'detail', conversion: 'view', reusableTechniques: ['detail'], avoidCopying: ['identity'] };
const input: AiGenerateInput = { workspaceId: 'fixture', taskId: 'fixture', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {},
  parameters: { productBrief: brief, creativeMethod: method, durationSeconds: 5, structuredOutputVersion: 1, generationContractVersion: 1, directorPlanVersion: 1 } };
// Project an existing example into the canonical model-only draft, without introducing runtime defaults.
function project(value: any, schema: any): any {
  if (schema.anyOf && value === undefined) return null;
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties).map(([key, child]) => [key, project(value[key], child)]));
  if (schema.type === 'array') return value.map((item: any) => project(item, schema.items));
  return value;
}
function draft(director = true, reference = false, batch = false, repair = false) {
  const contract = originalScriptContract({ factCount: 1, director, reference, batch, repair });
  const example = JSON.parse(originalPrompt('storyboard', { ...input.parameters, creativePolicyVersion: 1, directorPlanVersion: director ? 1 : undefined }).userPrompt).requiredOutput;
  example.shots.forEach((shot: any) => { shot.transition = 'cut'; });
  const normalized = validateOriginalPlan(example, brief);
  example.creativeBible = normalized.creativeBible;
  example.storyTimeline = normalized.storyTimeline;
  example.timelineTrace = [{ beatId: example.storyTimeline.beats[0].id, mechanismIds: ['m1'], audienceChange: 'new view', audioVisualRelation: 'detail and narration' }];
  return { contract, value: project(batch ? { variants: [example] } : example, contract.schema) };
}

test('all canonical script modes compile and validate only model-authored fields without mutation', () => {
  for (const director of [false, true]) for (const reference of [false, true]) for (const batch of [false, true]) for (const repair of [false, true]) {
    const { contract, value } = draft(director, reference, batch, repair), before = structuredClone(value);
    assert.deepEqual(validateOutput(value, contract), []);
    assert.deepEqual(value, before);
    const plan = batch ? value.variants[0] : value;
    if (!repair) assert.equal(validateOriginalPlan(plan, brief).shots.length, 1);
    if (director) assert.equal(plan.shots[0].videoPrompt, undefined);
    assert.equal(plan.creativeBible?.product, undefined);
    assert.equal(plan.referenceAdaptation, undefined);
  }
});

test('script contract rejects type coercion, invented enum options and injected server-owned fields', () => {
  const { contract, value } = draft();
  for (const change of [
    (v: any) => { v.shots[0].shotPlan.durationSeconds = '5'; },
    (v: any) => { v.shots[0].shotPlan.cameraPlan.framing = 'wide|medium|close-up|macro'; },
    (v: any) => { v.creativeBible.product = { briefSnapshot: brief }; },
    (v: any) => { v.shots[0].shotPlan.productEvidenceRefs = [2]; },
  ]) {
    const invalid = structuredClone(value); change(invalid);
    assert.ok(validateOutput(invalid, contract).length);
  }
});

test('script contract repairs only the script stage and still enforces semantic action coverage', async () => {
  const { value } = draft(), requests: AiGenerateInput[] = [];
  const invalid = structuredClone(value); invalid.shots[0].shotPlan.actionBeats[0].start = 1;
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, generate: async request => {
    requests.push(request);
    assert.equal((request.parameters.outputContract as any).name, 'original_script_v1');
    return { status: 'succeeded', outputReferences: { structured: requests.length === 1 ? invalid : value } };
  } };
  assert.deepEqual(validateOutput(invalid, draft().contract), []);
  const result = await generateOriginalPlans(provider, input, 1);
  assert.equal(result.status, 'succeeded'); assert.equal(requests.length, 2);
  assert.match(JSON.parse(String(requests[1].parameters.userPrompt)).validationFeedback, /actionBeats/);
});

test('creative concept contracts compile and reject missing concepts rather than inventing selections', () => {
  for (const reference of [false, true]) {
    const contract = creativeConceptContract(1, reference);
    assert.ok(validateOutput({}, contract).some(issue => issue.path === '/concepts'));
    assert.ok(validateOutput({ concepts: [] }, contract).length);
  }
});

test('unsupported contract versions stop before any model request', async () => {
  let calls = 0;
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, generate: async () => { calls++; throw Error('unexpected dispatch'); } };
  await assert.rejects(generateOriginalPlans(provider, { ...input, parameters: { ...input.parameters, generationContractVersion: 2 } }, 1), { code: 'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED' });
  assert.equal(calls, 0);
});

test('reference concept and canonical script contracts work together without duplicating execution text', async () => {
  const source = { durationSeconds: 20, shotMatches: [{ sourceStartSeconds: 0, sourceEndSeconds: 20, visual: 'detail then full cup' }], transcript: { text: 'look closer' } };
  const requests: AiGenerateInput[] = [];
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard', 'creative-screening'] }, generate: async request => {
    requests.push(request);
    const contract = request.parameters.outputContract as any;
    assert.ok(contract);
    let value;
    if (request.taskType === 'creative-screening') {
      const data = JSON.parse(String(request.parameters.userPrompt)), observation = data.referenceEvidence.observations[0];
      value = { mechanisms: [{ id: 'm1', function: 'reveal', relationship: 'detail to whole', interpretation: 'may invite attention', evidence: [{ observationId: observation.id, quote: observation.text }] }],
        concepts: ['detail', 'angle', 'comparison'].map(angle => ({ angle, hook: 'look closer', demonstration: 'show cup', payoff: 'full view', factIds: [1], whyItFitsProduct: 'visible shape',
          mappings: [{ mechanismId: 'm1', decision: 'replace', reason: 'adapt to cup', productFactIds: [1], expression: 'show new detail' }] })), selectedIndex: 0, selectionReason: 'visible evidence' };
    } else value = draft(true, true).value;
    assert.deepEqual(validateOutput(value, contract), []);
    return { status: 'succeeded', outputReferences: { structured: value } };
  } };
  const result = await generateOriginalPlans(provider, { ...input, parameters: { ...input.parameters, referenceAdaptationVersion: 1, creativePolicyVersion: 1, sourceEvidence: source } }, 1,
    [], undefined, undefined, async value => {
      const plan = value as OriginalPlan;
      return { ...plan, referenceAdaptation: { ...plan.referenceAdaptation!, review: { subject: adaptationSubject(plan), checks: adaptationDimensions.map(dimension => ({ dimension, passed: true, reason: 'grounded', evidence: [plan.shots[0].visual] })) } } };
    });
  assert.equal(result.status, 'succeeded'); assert.equal(requests.length, 2);
  const output = result.outputReferences!.structured as OriginalPlan;
  assert.ok(output.shots[0].videoPrompt); assert.ok(output.referenceAdaptation?.review);
});

test('evidence IDs bind task lineage and current execution text, exclude review metadata and resolve losslessly', () => {
  const plan = validateOriginalPlan(draft().value, brief);
  plan.shots[0].voiceover = 'first\r\nsecond "quoted" \\ path';
  plan.claimWarnings = ['not executed'];
  const first = auditEvidenceCatalog(plan, 'task-a'), same = auditEvidenceCatalog(structuredClone(plan), 'task-a');
  assert.deepEqual(first, same);
  assert.ok(first.entries.every(entry => !entry.path.includes('claimWarnings') && entry.quote !== 'not executed'));
  const ref = first.entries.find(entry => entry.field === 'voiceover')!;
  const raw = { creativeReview: { hook: { passed: true, reason: 'clear', evidence: [ref.id] } },
    requiredBenefitReview: [{ evidence: [{ evidenceId: ref.id }] }] }, before = structuredClone(raw);
  const resolved = resolveAuditEvidence(raw, first);
  assert.deepEqual(resolved.issues, []); assert.deepEqual(raw, before);
  assert.equal((resolved.output as any).requiredBenefitReview[0].evidence[0].quote, 'first\nsecond "quoted" \\ path');
  assert.ok(resolveAuditEvidence(raw, auditEvidenceCatalog(plan, 'task-b')).issues.length);
  const changed = structuredClone(plan); changed.shots[0].voiceover = 'changed';
  assert.ok(resolveAuditEvidence(raw, auditEvidenceCatalog(changed, 'task-a')).issues.length);
  const action = first.entries.find(entry => !entry.field)!;
  assert.ok(resolveAuditEvidence({ requiredBenefitReview: [{ evidence: [{ evidenceId: action.id }] }] }, first).issues.length);
});

test('ID audit format recovery uses the same script and returns server-resolved quotes', async () => {
  const plan = validateOriginalPlan(draft().value, brief), requests: AiGenerateInput[] = [];
  let report: any;
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, generate: async request => {
    requests.push(request);
    const data = JSON.parse(String(request.parameters.userPrompt));
    const id = requests.length === 1 ? 'invented-id' : data.evidenceCatalog.entries.find((e: any) => e.field === 'voiceover').id;
    assert.match(String(request.parameters.systemPrompt), /证据规则覆盖/);
    return { status: 'succeeded', outputReferences: { structured: { approved: true, issues: [], warnings: [],
      contentReview: { requiredFit: true, actionFeasible: true, narrativeComplete: true, readable: true, planConsistent: true },
      creativeReview: Object.fromEntries(creativeAuditDimensions.map(key => [key, { passed: true, reason: 'grounded', evidence: [id] }])),
      requiredBenefitReview: [{ requirementIndex: 1, coverage: 'explicit', highlighted: true, reason: 'present', evidence: [{ evidenceId: id }] }] } } };
  } };
  const image = fissionImageEvidence([{ bytes: Buffer.from('offline'), mimeType: 'image/jpeg' }]);
  const result = await auditFissionFacts(provider, input, brief, plan, ['show cup'], image,
    { structuredOutputVersion: 1, evidenceReferenceVersion: 1, creativeReview: true, onReview: async value => { report = value; } });
  assert.equal(requests.length, 2); assert.deepEqual(result.shots, plan.shots);
  assert.equal(report.creativeReview.hook.evidence[0], plan.shots[0].voiceover);
  assert.equal(report.requiredBenefitReview[0].evidence[0].shotIndex, 1);
  const data = requests.map(request => JSON.parse(String(request.parameters.userPrompt)));
  assert.deepEqual(data[0].evidenceCatalog, data[1].evidenceCatalog);
  assert.equal(data[1].auditFormatRecovery.issues[0].keyword, 'evidenceId');
});

test('structured diagnostics expose bounded counters and safe paths, never provider payloads', () => {
  const data = structuredGenerationDiagnostics([
    { variant: 1, stage: 'audit', status: 'failed', errorCode: 'AI_OUTPUT_SCHEMA_INVALID', issues: [{ path: '/warnings', message: 'api_key=private' }, { path: '/secret https://private.invalid' }] },
    { variant: 1, stage: 'audit', status: 'succeeded', errorCode: null, issues: null },
    { variant: 1, stage: 'script', status: 'unknown-execution', errorCode: 'PRIVATE_ERROR', issues: null },
    { variant: 1, stage: '__proto__', status: 'failed', errorCode: null, issues: null },
  ], true, 1);
  assert.equal(data.stages.length, 2); assert.equal(data.pendingScript, true);
  const audit = data.stages.find(stage => stage.stage === 'audit')!;
  assert.deepEqual([audit.used, audit.limit, audit.failed, audit.formatFailures], [2, 3, 1, 1]);
  assert.deepEqual(audit.paths, ['/warnings']);
  assert.ok(!JSON.stringify(data).includes('private')); assert.ok(!JSON.stringify(data).includes('PRIVATE_ERROR'));
});

test('new rollout flags can be disabled independently without upgrading historical parameters', () => {
  const keys = ['REFERENCE_ADAPTATION_ENABLED', 'STRUCTURED_GENERATION_ENABLED', 'STRUCTURED_GENERATION_CONTRACTS_ENABLED', 'STRUCTURED_GENERATION_EVIDENCE_ENABLED'];
  const old = keys.map(key => process.env[key]);
  try {
    keys.forEach(key => { delete process.env[key]; });
    const snapshot = referenceCreativeSnapshot();
    assert.equal(snapshot.generationContractVersion, 1); assert.equal(snapshot.evidenceReferenceVersion, 1);
    assertReferencePolicySnapshot(snapshot);
    assert.throws(() => assertReferencePolicySnapshot({ structuredOutputVersion: 2 }));
    assert.throws(() => assertReferencePolicySnapshot({ generationContractVersion: 1 }));
    assert.throws(() => assertReferencePolicySnapshot({ structuredOutputVersion: 1, evidenceReferenceVersion: 2 }));
    process.env.STRUCTURED_GENERATION_CONTRACTS_ENABLED = 'false';
    assert.equal(referenceCreativeSnapshot().generationContractVersion, undefined);
    assert.equal(referenceCreativeSnapshot().evidenceReferenceVersion, 1);
    process.env.STRUCTURED_GENERATION_ENABLED = 'false';
    assert.equal(referenceCreativeSnapshot().evidenceReferenceVersion, undefined);
    assert.equal(referenceCreativeSnapshot().structuredOutputVersion, undefined);
    assert.equal(snapshot.structuredOutputVersion, 1);
  } finally { keys.forEach((key, i) => { if (old[i] === undefined) delete process.env[key]; else process.env[key] = old[i]; }); }
});
