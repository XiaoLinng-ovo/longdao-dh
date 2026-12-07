import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { originalPlanValues, validateDistinctOriginalPlans, validateOriginalPlan, type OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import type { AiGenerateInput, AiGenerateResult, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import { extractStructuredOutput } from '../apps/server/src/workers/generation-output.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { adaptationRetryInstruction } from '../apps/server/src/infrastructure/quality-resilience.ts';
import { ContentAdaptationError } from '../apps/server/src/infrastructure/original-adaptation.ts';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
const brief = { name: '水杯', facts: ['容量500ml'], appearance: '白色杯身', prohibitedClaims: '', imageAssetIds: ['10000000-0000-0000-0000-000000000001'] };
const method = { hookPattern: '提问', pacing: '简短', demonstration: '特写', conversion: '查看', reusableTechniques: ['提问'], avoidCopying: ['不用原场景'] };
const legacyPlan = (index: number): OriginalPlan => ({ title: `创意${index}`, creativeConcept: `全新场景${index}`, adaptationNotes: '重新设计场景', publishCopy: '查看规格', shots: [{ index: 1, durationSeconds: 5, visual: `白杯场景${index}`, videoPrompt: '白杯在自然光下转动', voiceover: `看看杯子${index}`, sellingPoint: '容量500ml', factIds: [1] }] });
const plan = (index: number): OriginalPlan => { const source = legacyPlan(index); return validateOriginalPlan({ ...source, ...originalProductionExample(source.shots, brief) }, brief); };
const input: AiGenerateInput = { workspaceId: 'workspace', taskId: 'task', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {}, parameters: { productBrief: brief, creativeMethod: method, durationSeconds: 5, count: 3 } };
function fixture(generate: AiProvider['generate']): AiProvider { return { name: 'fixture', capabilities: { taskTypes: ['storyboard', 'batch-fission'] }, generate }; }
const success = (structured: unknown): AiGenerateResult => ({ status: 'succeeded', outputReferences: { structured } });

test('general-benefit reminders persist through generation checkpoints without regeneration or rewriting',async()=>{
  let creations=0,reviews=0;
  const candidate={...plan(1),shots:[{...plan(1).shots[0],voiceover:'保暖又好看'}]};
  const warning='第1镜头口播“保暖”缺少资料，可补充商品说明核实';
  const saved:unknown[][]=[];
  const creator=fixture(async request=>{
    creations++;
    const prompt=JSON.parse(String(request.parameters.userPrompt));
    assert.match(prompt.requiredFactsInstruction,/一般非量化非保证性卖点缺少独立依据时仅提醒/);
    return success(candidate);
  });
  const reviewer=fixture(async()=>{reviews++;return success({approved:true,issues:[],warnings:[warning],requiredBenefitReview:[{requirementIndex:1,coverage:'explicit',highlighted:true,reason:'口播直接表达保暖',evidence:[{shotIndex:1,field:'voiceover',quote:'保暖又好看'}]}]});});
  const evidence=fissionImageEvidence([{bytes:Buffer.from('fixture'),mimeType:'image/jpeg'}]);
  const result=await generateOriginalPlans(creator,{...input,parameters:{...input.parameters,requiredFacts:['容量500ml']}},1,[],undefined,async variants=>{saved.push(variants);},async value=>{
    return validateOriginalPlan(await auditFissionFacts(reviewer,input,brief,validateOriginalPlan(value,brief),[],evidence),brief);
  });
  assert.equal(creations,1);assert.equal(reviews,1);
  const output=extractStructuredOutput(result)!;
  assert.deepEqual(output.claimWarnings,[warning]);
  assert.deepEqual((saved[0][0] as OriginalPlan).claimWarnings,[warning]);
  assert.deepEqual(output.shots,candidate.shots);
});

test('nonfatal adaptation metadata is sanitized without another model request', async () => {
  let calls = 0;
  const candidate = { ...plan(1), adaptation: {
    sourceDurationSeconds: '38', retainedMethods: ['demo', 'demonstration'],
    omittedMethods: [{ method: 'hook pattern', reason: 'insufficient evidence' }, { method: 'CTA', reason: 'unknown reason' }],
    selectedFactIds: [99], actionOutline: null,
  } };
  const result = await generateOriginalPlans(fixture(async () => { calls++; return success(candidate); }), input, 1,
    [], undefined, undefined, async value => validateOriginalPlan(value, brief, '', [], 5));
  const output = extractStructuredOutput(result)!;
  assert.equal(calls, 1);
  assert.deepEqual(output.shots, candidate.shots);
  const adaptation = output.adaptation as Record<string, unknown>;
  assert.deepEqual(adaptation.selectedFactIds, [1]);
  assert.deepEqual(adaptation.retainedMethods, ['demonstration']);
  assert.deepEqual(adaptation.omittedMethods, [
    { method: 'hookPattern', reason: 'insufficient-evidence' },
    { method: 'pacing', reason: 'optional-expression' },
    { method: 'conversion', reason: 'optional-expression' },
  ]);
});

test('adaptation rejection rewrites once with structured feedback and never loses confirmed versions', async () => {
  let calls = 0, reviews = 0;
  const provider = fixture(async request => {
    const data = JSON.parse(String(request.parameters.userPrompt));
    assert.equal(data.variantIndex, 2);
    assert.equal(data.existingStoryboards.length, 1);
    if (calls++) { assert.match(data.validationFeedback, /精简动作或延长时长/); assert.ok(data.validationFeedback.includes(adaptationRetryInstruction)); }
    else assert.equal(data.validationFeedback, undefined);
    return success(plan(2));
  });
  const result = await generateOriginalPlans(provider, input, 2, [plan(1)], undefined, undefined, async candidate => {
    if (!reviews++) throw new ContentAdaptationError('精简动作或延长时长');
    return candidate as OriginalPlan;
  });
  assert.equal(calls, 2);
  assert.deepEqual(extractStructuredOutput(result)?.variants, [plan(1), plan(2)]);
  calls = 0; reviews = 0;
  await assert.rejects(() => generateOriginalPlans(provider, input, 2, [plan(1)], undefined, undefined, async () => {
    throw new ContentAdaptationError('精简动作或延长时长');
  }), { code: 'ORIGINAL_ADAPTATION_INVALID' });
  assert.equal(calls, 3);
});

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

test('recreation strategy sends a different constrained direction for each requested version', async () => {
  const directions: Array<{ label: string; instruction: string }> = [];
  const parameters = { ...input.parameters, count: 4, recreationPolicy: { version: 1, variants: ['structure', 'scene', 'opening', 'expression'] } };
  const provider = fixture(async request => {
    const prompt = JSON.parse(String(request.parameters.userPrompt));
    assert.equal(prompt.requestedVariantCount, 1);
    assert.equal(prompt.variantIndex, directions.length + 1);
    assert.deepEqual(prompt.product.facts, [{ id: 1, fact: brief.facts[0] }]);
    directions.push(prompt.recreationDirection);
    return success(plan(prompt.variantIndex));
  });
  await assert.rejects(() => generateOriginalPlans(provider, { ...input, parameters }, 3), /版本策略/);
  assert.equal(directions.length, 0);
  await generateOriginalPlans(provider, { ...input, parameters }, 4);
  assert.deepEqual(directions.map(direction => direction.label), ['结构借鉴', '场景变化', '开头变化', '表达变化']);
  assert.ok(directions.every(direction => /不得突破主体一致性、已确认事实/.test(direction.instruction)));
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
  assert.equal(calls, 3);
  assert.equal(result.outputReferences?.text, 'not JSON');
  assert.throws(() => originalPlanValues(extractStructuredOutput(result)), /可解析.*JSON.*不是视频模型连接问题/);
});

test('invalid fields and duplicate plans still fail validation before rendering', async () => {
  const invalid = { ...plan(2), shots: [{ ...plan(2).shots[0], videoPrompt: '' }] };
  await assert.rejects(() => generateOriginalPlans(fixture(async () => success(invalid)), input, 2, [plan(1)]), /videoPrompt/);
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


test('two adaptation retries succeed on the third creation with exact enum feedback and retained versions', async () => {
  let calls=0,reviews=0;const snapshots:unknown[][]=[];
  const result=await generateOriginalPlans(fixture(async request=>{
    const data=JSON.parse(String(request.parameters.userPrompt));
    assert.equal(data.variantIndex,2);assert.deepEqual(data.existingStoryboards,[{title:plan(1).title,creativeConcept:plan(1).creativeConcept,
      shots:plan(1).shots.map(shot=>({visual:shot.visual,voiceover:shot.voiceover,sellingPoint:shot.sellingPoint}))}]);
    assert.equal(data.validationAttempt,calls===0?undefined:calls);
    if(calls++){
      assert.ok(data.validationFeedback.includes(adaptationRetryInstruction));
      assert.match(data.validationFeedback,/time-budget、optional-expression、insufficient-evidence/);
    }else assert.equal(data.validationFeedback,undefined);
    return {...success(plan(2)),costAmountNumber:2,providerRequestId:'request-'+calls};
  }),input,2,[plan(1)],undefined,async versions=>{snapshots.push(versions);},async candidate=>{
    if(reviews++<2)throw new ContentAdaptationError('固定枚举不匹配');return candidate as OriginalPlan;
  });
  assert.equal(calls,3);assert.equal(reviews,3);assert.equal(result.costAmountNumber,6);
  assert.deepEqual(result.metadata?.providerRequestIds,['request-1','request-2','request-3']);
  assert.deepEqual(extractStructuredOutput(result)?.variants,[plan(1),plan(2)]);
  assert.deepEqual(snapshots,[[plan(1),plan(2)]]);
});

test('adaptation error codes from provider failure results and thrown errors also receive retry feedback',async()=>{
  for(const mode of ['result','throw'] as const){
    let calls=0;
    const result=await generateOriginalPlans(fixture(async request=>{
      const data=JSON.parse(String(request.parameters.userPrompt));
      if(calls++===0){
        if(mode==='throw')throw Object.assign(new Error('invalid enum'),{code:'ORIGINAL_ADAPTATION_INVALID'});
        return {status:'failed',metadata:{errorCode:'ORIGINAL_ADAPTATION_INVALID',errorMessage:'invalid enum'}};
      }
      assert.ok(data.validationFeedback.includes(adaptationRetryInstruction));return success(plan(1));
    }),input,1);
    assert.equal(calls,2);assert.equal(result.status,'succeeded');
  }
});

test('pending invalid adaptation uses the saved attempt and two retries without saving a rejected candidate',async()=>{
  let calls=0,reviews=0,clears=0;
  const result=await generateOriginalPlans(fixture(async request=>{
    calls++;assert.ok(JSON.parse(String(request.parameters.userPrompt)).validationFeedback.includes(adaptationRetryInstruction));return success(plan(2));
  }),input,2,[plan(1)],undefined,undefined,async candidate=>{
    if(reviews++<2)throw new ContentAdaptationError('invalid enum');return candidate as OriginalPlan;
  },plan(2),async()=>{clears++;});
  assert.equal(calls,2);assert.equal(reviews,3);assert.equal(clears,2);
  assert.deepEqual(extractStructuredOutput(result)?.variants,[plan(1),plan(2)]);
});

test('two JSON format failures recover on the final attempt',async()=>{
  let calls=0;
  const result=await generateOriginalPlans(fixture(async request=>{
    if(calls++)assert.match(JSON.parse(String(request.parameters.userPrompt)).validationFeedback,/合法JSON/);
    return calls<3?{status:'succeeded',outputReferences:{text:'not JSON'}}:success(plan(1));
  }),input,1);
  assert.equal(calls,3);assert.equal(result.metadata?.formatRetries,2);assert.equal(extractStructuredOutput(result)?.title,plan(1).title);
});
