import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { originalPlanValues, validateDistinctOriginalPlans, validateOriginalPlan, type OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import type { AiGenerateInput, AiGenerateResult, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import { extractStructuredOutput } from '../apps/server/src/workers/generation-output.ts';
const brief = { name: '水杯', facts: ['容量500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: ['10000000-0000-0000-0000-000000000001'] };
const method = { hookPattern: '提问', pacing: '简短', demonstration: '特写', conversion: '查看', reusableTechniques: ['提问'], avoidCopying: ['不用原场景'] };
const plan = (index: number): OriginalPlan => ({ title: `创意${index}`, creativeConcept: `全新场景${index}`, adaptationNotes: '重新设计场景', publishCopy: '查看规格', shots: [{ index: 1, durationSeconds: 5, visual: `白杯场景${index}`, videoPrompt: '白杯在自然光下转动', voiceover: `看看杯子${index}`, sellingPoint: '容量500ml', factIds: [1] }] });
const input: AiGenerateInput = { workspaceId: 'workspace', taskId: 'task', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {}, parameters: { productBrief: brief, creativeMethod: method, durationSeconds: 5, count: 3 } };
function fixture(generate: AiProvider['generate']): AiProvider { return { name: 'fixture', capabilities: { taskTypes: ['storyboard', 'batch-fission'] }, generate }; }
const success = (structured: unknown): AiGenerateResult => ({ status: 'succeeded', outputReferences: { structured } });

test('storyboards generate the requested versions individually and include existing creative context', async () => {
  const calls: AiGenerateInput[] = [];
  const result = await generateOriginalPlans(fixture(async request => { calls.push(request); return { ...success(plan(Number(request.parameters.variantIndex))), costAmountNumber: 2, providerRequestId: `request-${calls.length}` }; }), input, 3);
  const output = extractStructuredOutput(result)!;
  assert.equal((output.variants as unknown[]).length, 3);
  assert.equal(output.title, plan(1).title);
  assert.equal(calls.length, 3);
  assert.equal(result.costAmountNumber, 6);
  calls.forEach((request, index) => {
    const prompt = JSON.parse(String(request.parameters.userPrompt));
    assert.equal(prompt.requestedVariantCount, 1);
    assert.equal(prompt.variantIndex, index + 1);
    assert.equal(prompt.existingStoryboards.length, index);
    assert.equal(prompt.targetDurationSeconds, 5);
    assert.match(prompt.instructions, /不得重复 existingStoryboards/);
  });
});

test('adding versions preserves script one and makes only missing model calls', async () => {
  const existing = [plan(1)]; let calls = 0;
  const result = await generateOriginalPlans(fixture(async request => { calls++; assert.equal(request.parameters.variantIndex, 2); return success(plan(2)); }), input, 2, existing);
  const output = extractStructuredOutput(result)!;
  assert.deepEqual(output.variants, [plan(1), plan(2)]);
  assert.deepEqual(existing, [plan(1)]);
  assert.equal(calls, 1);
  assert.equal(result.metadata?.reusedStoryboardCount, 1);
});

test('matching and reduced batch counts reuse saved scripts without creative-model calls', async () => {
  const provider = fixture(async () => { assert.fail('must reuse saved plans'); });
  for (const count of [1, 2]) {
    const result = await generateOriginalPlans(provider, { ...input, taskType: 'batch-fission' }, count, [plan(1), plan(2)]);
    assert.deepEqual(extractStructuredOutput(result)?.variants, [plan(1), plan(2)].slice(0, count));
    assert.equal(result.metadata?.generatedStoryboardCount, 0);
  }
});

test('legacy single storyboard is automatically supplemented for a larger batch', async () => {
  let calls = 0;
  const result = await generateOriginalPlans(fixture(async () => { calls++; return success({ variants: [plan(2)] }); }), { ...input, taskType: 'batch-fission' }, 2, [plan(1)]);
  assert.equal(calls, 1);
  assert.deepEqual(extractStructuredOutput(result)?.variants, [plan(1), plan(2)]);
});

test('malformed model JSON is retried once rather than reported as a count mismatch', async () => {
  let calls = 0;
  const result = await generateOriginalPlans(fixture(async () => ++calls === 1
    ? { status: 'succeeded', outputReferences: { text: '{ variants": [] }', structured: null } } : success(plan(2))), input, 2, [plan(1)]);
  assert.equal(calls, 2);
  assert.equal(result.metadata?.formatRetries, 1);
  assert.deepEqual(extractStructuredOutput(result)?.variants, [plan(1), plan(2)]);
});

test('persistent format failures are bounded and retained for diagnosis', async () => {
  let calls = 0;
  const result = await generateOriginalPlans(fixture(async () => { calls++; return { status: 'succeeded', outputReferences: { text: 'not JSON', structured: null } }; }), input, 2);
  assert.equal(calls, 2);
  assert.equal(result.outputReferences?.text, 'not JSON');
  assert.throws(() => originalPlanValues(extractStructuredOutput(result)), /可解析.*JSON.*不是视频模型连接问题/);
});

test('invalid fields and duplicate plans still fail validation before rendering', async () => {
  const invalid = { ...plan(2), shots: [{ ...plan(2).shots[0], videoPrompt: '' }] };
  const result = await generateOriginalPlans(fixture(async () => success(invalid)), input, 2, [plan(1)]);
  assert.throws(() => originalPlanValues(extractStructuredOutput(result)).map(value => validateOriginalPlan(value, brief, '', [], 5)), /videoPrompt/);
  assert.throws(() => validateDistinctOriginalPlans([plan(1), plan(1)]), /重复/);
  assert.throws(() => originalPlanValues({ variants: [] }), /至少 1 版/);
});

test('provider failure and cancellation stop subsequent requests', async () => {
  let calls = 0;
  const provider = fixture(async () => { calls++; return { status: 'failed', metadata: { errorMessage: 'unavailable' } }; });
  assert.equal((await generateOriginalPlans(provider, input, 3)).status, 'failed');
  assert.equal(calls, 1);
  await assert.rejects(() => generateOriginalPlans(provider, input, 3, [], async () => { throw new Error('cancelled'); }), /cancelled/);
  assert.equal(calls, 1);
  for (const count of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(() => generateOriginalPlans(provider, input, count), /正整数/);
  assert.equal(calls, 1);
});

test('custom seven and twenty-one versions supplement saved scripts without fixed limits', async () => {
  for (const count of [7, 21]) {
    let calls = 0;
    const existing = [plan(1)];
    const result = await generateOriginalPlans(fixture(async request => {
      calls++;
      return success(plan(Number(request.parameters.variantIndex)));
    }), input, count, existing);
    const variants = originalPlanValues(extractStructuredOutput(result));
    assert.equal(variants.length, count);
    assert.equal(calls, count - 1);
    assert.deepEqual(variants[0], existing[0]);
    validateDistinctOriginalPlans(variants.map(value => validateOriginalPlan(value, brief, '', [], 5)));
  }
});
