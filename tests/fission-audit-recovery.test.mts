import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import { creativeAuditDimensions, fissionAuditContract } from '../apps/server/src/infrastructure/fission-audit-contract.ts';
import { validateOutput } from '../apps/server/src/infrastructure/structured-output.ts';
import { scriptValidationRetryFeedback } from '../apps/server/src/infrastructure/quality-resilience.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import type { AiGenerateInput, AiGenerateResult, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';

const input = { workspaceId: 'fixture', taskId: 'fixture', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {} };
const brief = { name: 'bed set', facts: ['cotton'], appearance: 'as pictured', imageAssetIds: [], prohibitedClaims: '' };
const plan = { title: 'title', shots: [{ visual: 'show set', videoPrompt: 'pink stripes at the window', voiceover: 'first\nsecond' }] } as OriginalPlan;
const image = fissionImageEvidence([{ bytes: Buffer.from('offline fixture'), mimeType: 'image/jpeg' }]);
const ok = { approved: true, issues: [], warnings: [] };
const response = (value: unknown): AiGenerateResult => ({ status: 'succeeded', outputReferences: { structured: value } });
function fixture(values: (AiGenerateResult | Error)[], requests: AiGenerateInput[] = []): AiProvider {
  return { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, generate: async value => {
    requests.push(value);
    const result = values.shift();
    if (result instanceof Error) throw result;
    assert.ok(result, 'unexpected extra provider request');
    return result;
  } };
}
const creative = (quote: string) => Object.fromEntries(creativeAuditDimensions.map(key => [key, { passed: true, reason: 'grounded', evidence: [quote] }]));

test('audit format repair retains exactly the same script and includes structured path feedback', async () => {
  const requests: AiGenerateInput[] = [], events: unknown[] = [], before = structuredClone(plan);
  const reviewed = await auditFissionFacts(fixture([response({ approved: true, issues: [] }), response(ok)], requests), input, brief, plan, [], image,
    { structuredOutputVersion: 1, onRecovery: async value => { events.push(value); } });
  assert.equal(requests.length, 2);
  assert.equal(events.length, 1);
  const first = JSON.parse(String(requests[0].parameters.userPrompt)), second = JSON.parse(String(requests[1].parameters.userPrompt));
  assert.deepEqual(first.plan, second.plan);
  assert.equal(second.auditFormatRecovery.attempt, 2);
  assert.ok(second.auditFormatRecovery.issues.some((issue: any) => issue.path === '/warnings'));
  assert.deepEqual(reviewed.shots, before.shots);
  assert.deepEqual(plan, before);
});

test('missing conclusions and invented quotes repair the audit rather than pass or rewrite the script', async () => {
  for (const invalid of [null, creative('invented quote')]) {
    const requests: AiGenerateInput[] = [];
    const result = await auditFissionFacts(fixture([response({ ...ok, creativeReview: invalid }), response({ ...ok, creativeReview: creative('first\nsecond') })], requests),
      input, brief, plan, [], image, { structuredOutputVersion: 1, creativeReview: true });
    assert.equal(requests.length, 2);
    assert.deepEqual(result.shots, plan.shots);
  }
});

test('format failure is bounded, keeps pending script and is not routed into script regeneration', async () => {
  const requests: AiGenerateInput[] = [];
  await assert.rejects(auditFissionFacts(fixture(Array(3).fill(response({})), requests), input, brief, plan, [], image, { structuredOutputVersion: 1 }), error => {
    assert.equal((error as any).code, 'FISSION_AUDIT_FORMAT_INVALID');
    assert.equal(scriptValidationRetryFeedback(error), undefined);
    assert.match(String(error), /脚本已保留/);
    return true;
  });
  assert.equal(requests.length, 3);
  assert.deepEqual(requests.map(r => JSON.parse(String(r.parameters.userPrompt)).auditFormatRecovery?.attempt), [undefined, 2, 3]);
});

test('legacy audits do not acquire new schema requirements or extra paid retries', async () => {
  const requests: AiGenerateInput[] = [];
  await assert.rejects(auditFissionFacts(fixture([response({})], requests), input, brief, plan, [], image), { code: 'FISSION_FACT_CHECK_UNAVAILABLE' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].parameters.outputContract, undefined);
  assert.deepEqual((await auditFissionFacts(fixture([response({ approved: true, issues: [] })]), input, brief, plan, [], image)).shots, plan.shots);
});

test('factual rejection, refusal, unknown dispatch and exhausted journal never trigger format retries', async () => {
  const cases = [
    { value: response({ approved: false, issues: ['unsupported price'], warnings: [] }), code: 'FISSION_FACT_CHECK_FAILED' },
    ...['AI_OUTPUT_REFUSED', 'AI_PROVIDER_TIMEOUT', 'CREATIVE_EXECUTION_UNKNOWN', 'CREATIVE_REQUEST_BUDGET_EXHAUSTED', 'QUALITY_DISPATCH_PAUSED'].map(code => ({
      value: Object.assign(new Error('stop'), { code }), code,
    })),
    { value: { status: 'failed', metadata: { errorCode: 'AI_OUTPUT_REFUSED' } } as AiGenerateResult, code: 'AI_OUTPUT_REFUSED' },
  ];
  for (const item of cases) {
    const requests: AiGenerateInput[] = [];
    await assert.rejects(auditFissionFacts(fixture([item.value], requests), input, brief, plan, [], image, { structuredOutputVersion: 1 }), { code: item.code });
    assert.equal(requests.length, 1);
  }
});

test('known provider output format errors can recover, but invalid output never defaults to approval', async () => {
  for (const errorCode of ['AI_OUTPUT_JSON_INVALID', 'AI_OUTPUT_SCHEMA_INVALID', 'AI_OUTPUT_TRUNCATED']) {
    const requests: AiGenerateInput[] = [];
    await auditFissionFacts(fixture([{ status: 'failed', metadata: { errorCode } }, response(ok)], requests), input, brief, plan, [], image, { structuredOutputVersion: 1 });
    assert.equal(requests.length, 2);
  }
});

test('appearance adjustment and format repair share the same three-call budget', async () => {
  const adjustment = { approved: false, issues: [], warnings: [], visualAdjustments: [{ shotIndex: 1, field: 'videoPrompt', phrase: 'pink stripes' }] };
  const requests: AiGenerateInput[] = [];
  const reviewed = await auditFissionFacts(fixture([response({}), response(adjustment), response(ok)], requests), input, brief, plan, [], image,
    { structuredOutputVersion: 1, allowVisualAdjustment: true });
  assert.equal(requests.length, 3);
  assert.notEqual(reviewed.shots[0].videoPrompt, plan.shots[0].videoPrompt);
  const exhausted: AiGenerateInput[] = [];
  await assert.rejects(auditFissionFacts(fixture([response({}), response({}), response(adjustment)], exhausted), input, brief, plan, [], image,
    { structuredOutputVersion: 1, allowVisualAdjustment: true }), { code: 'FISSION_AUDIT_RECOVERY_EXHAUSTED' });
  assert.equal(exhausted.length, 3);
});

test('all conditional audit contracts compile and do not mutate nullable outputs', () => {
  for (const creativeReview of [false, true]) for (const adaptation of [false, true]) for (const referenceAdaptation of [false, true]) {
    const contract = fissionAuditContract({ creativeReview, adaptation, referenceAdaptation, requiredCount: 2, visualAdjustment: true });
    const report = { ...ok, requiredBenefitReview: null, visualAdjustments: null,
      ...(creativeReview ? { creativeReview: null } : {}), ...(adaptation ? { contentReview: null } : {}), ...(referenceAdaptation ? { referenceAdaptationReview: null } : {}) };
    const before = structuredClone(report);
    assert.deepEqual(validateOutput(report, contract), []);
    assert.deepEqual(report, before);
  }
});

test('script pipeline creates once while audit repairs locally, and resumes a pending script without creation', async () => {
  const shots=[{index:1,durationSeconds:5,visual:'show product',videoPrompt:'show product',voiceover:'first\nsecond',sellingPoint:'cotton',factIds:[1]}];
  const candidate={title:'title',creativeConcept:'show product',adaptationNotes:'new setting',publishCopy:'copy',shots,...originalProductionExample(shots,brief)};
  const request={...input,parameters:{structuredOutputVersion:1,productBrief:brief,durationSeconds:5,
    creativeMethod:{hookPattern:'show',pacing:'fast',demonstration:'detail',conversion:'view',reusableTechniques:['detail'],avoidCopying:['identity']}}};
  for (const pending of [undefined,candidate]) {
    const scripts:AiGenerateInput[]=[],audits:AiGenerateInput[]=[];
    const creator=fixture([response(candidate)],scripts),auditor=fixture([response({}),response(ok)],audits);
    const result=await generateOriginalPlans(creator,request,1,[],undefined,undefined,
      value=>auditFissionFacts(auditor,input,brief,value as OriginalPlan,[],image,{structuredOutputVersion:1}),pending);
    assert.equal(result.status,'succeeded');assert.equal(scripts.length,pending?0:1);assert.equal(audits.length,2);
  }
  const scripts:AiGenerateInput[]=[],audits:AiGenerateInput[]=[];
  await assert.rejects(generateOriginalPlans(fixture([response(candidate)],scripts),request,1,[],undefined,undefined,
    value=>auditFissionFacts(fixture(Array(3).fill(response({})),audits),input,brief,value as OriginalPlan,[],image,{structuredOutputVersion:1})),{code:'FISSION_AUDIT_FORMAT_INVALID'});
  assert.equal(scripts.length,1);assert.equal(audits.length,3);
});
