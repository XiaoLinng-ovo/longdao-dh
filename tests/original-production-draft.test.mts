import assert from 'node:assert/strict';
import { test } from 'node:test';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalShotPrompt } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { originalStagingPolicy } from '../apps/server/src/infrastructure/original-staging.ts';
import { productionVideoSuffix } from '../apps/server/src/infrastructure/original-production.ts';
import { analysisRequestPolicy } from '../apps/server/src/infrastructure/ai-providers/analysis-policy.ts';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import { RequestTimeoutError } from '../apps/server/src/infrastructure/request-deadline.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';

const brief = { name: '水杯', appearance: '白色杯身黑色杯盖', facts: ['带杯盖'], prohibitedClaims: '禁止保证不漏水', imageAssetIds: [] };
const parameters = { productBrief: brief, creativeMethod: { hookPattern: '使用演示', pacing: '快节奏', demonstration: '打开杯盖', conversion: '查看细节', reusableTechniques: ['动作展示'], avoidCopying: ['原片人物'] }, durationSeconds: 15, videoGenerationModel: 'seedance-2.0' };
const input = { workspaceId: 'fixture', taskId: 'diagnostic-fixture', taskType: 'storyboard', inputReferences: {}, parameters };

test('draft prompt has bounded size without losing dynamic continuity and selling-point fields', () => {
  const prompt = originalPrompt('storyboard', parameters), data = JSON.parse(prompt.userPrompt);
  assert.equal(prompt.productionDraftVersion, 1);
  // Baseline before this repair: 16037 prompt characters, 9382 schema characters.
  assert.ok(prompt.systemPrompt.length + prompt.userPrompt.length <= 16037 * .65);
  assert.ok(JSON.stringify(data.requiredOutput).length <= 9382 * .45);
  assert.ok(prompt.systemPrompt.includes(originalStagingPolicy));
  const draft = data.requiredOutput;
  assert.equal(draft.creativeBible.product, undefined);
  assert.equal(draft.creativeBible.version, undefined);
  assert.equal(draft.storyTimeline.creativeBible, undefined);
  assert.ok(draft.creativeBible.environments[0].lightSources.length);
  let end = 0;
  for (const beat of draft.storyTimeline.beats) {
    assert.equal(beat.range.startSeconds, end);
    assert.ok(beat.range.endSeconds > beat.range.startSeconds);
    assert.ok(beat.visual && beat.action && beat.openingState && beat.endingState && beat.camera);
    end = beat.range.endSeconds;
  }
  assert.equal(end, 15);
  assert.ok(draft.storyTimeline.sellingPointCoverage.every((item: any) => item.demonstrationAction && item.expectedVisibleEvidence && item.beatIds.length));
  assert.ok(draft.continuityContracts.every((item: any) => !Object.keys(item).length));
});

test('minimal draft expands server-owned fields and forwards exact state and interaction to video prompts', () => {
  const draft = JSON.parse(originalPrompt('storyboard', { ...parameters, durationSeconds: 30 }).userPrompt).requiredOutput;
  delete draft.adaptation;
  draft.creativeBible.characters = [{ id: 'presenter', identityDescription: '同一演示者', wardrobe: '白衬衫' }];
  for (const beat of draft.storyTimeline.beats) {
    beat.characterIds = ['presenter'];
    beat.openingState = '右手握杯身，左手握杯盖';
    beat.endingState = '左手拿起杯盖，右手持杯身';
    beat.interaction = { actorCharacterId: 'presenter', target: '杯盖', action: '拧开杯盖', visibleResult: '杯盖与杯身分离' };
  }
  const plan = validateOriginalPlan(draft, brief, '', [], 30);
  assert.deepEqual(plan.creativeBible!.product.briefSnapshot, brief);
  assert.equal(plan.continuityContracts!.length, plan.shots.length - 1);
  assert.equal(plan.continuityContracts![0].outgoingState.product.usageState, '左手拿起杯盖，右手持杯身');
  for (const shot of plan.shots) {
    const prompt = originalShotPrompt(shot, brief, false);
    assert.ok(prompt.startsWith('[全局视觉锚点] '));
    assert.ok(prompt.endsWith(productionVideoSuffix));
    const body = JSON.parse(prompt.slice(prompt.indexOf('{'), prompt.lastIndexOf('}') + 1));
    assert.ok(body.productionBeats.every((beat: any) => beat.openingState === '右手握杯身，左手握杯盖' && beat.endingState === '左手拿起杯盖，右手持杯身' && beat.interaction.visibleResult === '杯盖与杯身分离'));
    assert.equal(body.sharedCharacters[0].wardrobe, '白衬衫');
  }
  const reread = validateOriginalPlan(JSON.parse(JSON.stringify(plan)), brief, '', [], 30);
  assert.deepEqual(reread, plan);
});

test('existing variants supply creative summaries, not repeated execution contexts and product snapshots', () => {
  const shot = { visual: '右手拧开杯盖', voiceover: '看这里', sellingPoint: '带杯盖', productionContext: { privateSnapshot: 'do-not-repeat' } };
  const prompt = originalPrompt('storyboard', { ...parameters, existingStoryboards: [{ title: '已完成版本', creativeConcept: '开盖演示', shots: [shot] }] });
  const existing = JSON.parse(prompt.userPrompt).existingStoryboards[0];
  assert.equal(existing.title, '已完成版本');
  assert.deepEqual(existing.shots, [{ visual: shot.visual, voiceover: shot.voiceover, sellingPoint: shot.sellingPoint }]);
  assert.ok(!prompt.userPrompt.includes('do-not-repeat'));
});

test('generation normalizes empty optional shotPlan before audit without another model call', async () => {
  for (const shotPlan of [null, {}]) {
    let calls = 0, audits = 0;
    const candidate = JSON.parse(originalPrompt('storyboard', parameters).userPrompt).requiredOutput;
    delete candidate.adaptation;
    candidate.shots.forEach((shot: any) => { shot.shotPlan = shotPlan; });
    const provider = { generate: async () => { calls++; return { status: 'succeeded' as const, outputReferences: { structured: candidate } }; } };
    const result = await generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async value => {
      audits++;
      return validateOriginalPlan(value, brief, '', [], 15);
    });
    assert.equal(result.status, 'succeeded');
    assert.equal(calls, 1);
    assert.equal(audits, 1);
    assert.ok(candidate.shots.every((shot: any) => shot.shotPlan === shotPlan));
  }
});

test('director mode cannot downgrade an empty execution plan to a freeform shot', async () => {
  let calls = 0;
  const candidate = JSON.parse(originalPrompt('storyboard', parameters).userPrompt).requiredOutput;
  delete candidate.adaptation;
  candidate.shots.forEach((shot: any) => { shot.shotPlan = null; });
  const provider = { generate: async () => { calls++; return { status: 'succeeded' as const, outputReferences: { structured: candidate } }; } };
  await assert.rejects(() => generateOriginalPlans(provider as any, { ...input, parameters: { ...parameters, directorPlanVersion: 1 } }, 1), /完整shotPlan/);
  assert.equal(calls, 3);
});

test('draft script policy has a dedicated deadline and cannot weaken other stages or legacy calls', () => {
  for (const type of ['storyboard', 'batch-fission']) {
    assert.deepEqual(analysisRequestPolicy(type, { productionDraftVersion: 1 }), { timeoutMs: 300000, maxRetries: 0 });
    assert.deepEqual(analysisRequestPolicy(type, { productionDraftVersion: 1, creativeRequestJournalVersion: 1 }), { timeoutMs: 300000, maxRetries: 0 });
    assert.deepEqual(analysisRequestPolicy(type, { creativeEfficiencyVersion: 1 }), { timeoutMs: 600000, maxRetries: 0 });
    assert.deepEqual(analysisRequestPolicy(type, { creativeEfficiencyVersion: 1, productionDraftVersion: 1, creativeRequestJournalVersion: 1 }), { timeoutMs: 600000, maxRetries: 0 });
  }
  assert.equal(analysisRequestPolicy('storyboard', {}), null);
  assert.deepEqual(analysisRequestPolicy('creative-screening', { productionDraftVersion: 1 }), { timeoutMs: 60000, maxRetries: 0 });
  assert.deepEqual(analysisRequestPolicy('frame-analysis', { workflowVersion: 2 }), { timeoutMs: 180000, maxRetries: 0 });
});

test('unknown script execution is not resubmitted by provider or validation retries', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new RequestTimeoutError(300000); });
  const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture-secret', model: 'fixture', maxRetries: 2 });
  const result = await generateOriginalPlans(provider, input, 1);
  assert.equal(result.status, 'failed');
  assert.equal(calls, 1);
  assert.equal(result.metadata!.attempts, 1);
  assert.equal(result.metadata!.timeoutMs, 300000);
  assert.equal(result.metadata!.phase, 'request');
  assert.equal(result.metadata!.errorCode, 'AI_PROVIDER_TIMEOUT');
  assert.match(String(result.metadata!.errorMessage), /未自动重复提交/);
  assert.ok(!JSON.stringify(result).includes('fixture-secret'));
});

test('efficient script expansion keeps its deadline through production prompts and journal flags', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new RequestTimeoutError(600000); });
  const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture-secret', model: 'fixture', maxRetries: 2 });
  const result = await generateOriginalPlans(provider, { ...input, parameters: { ...parameters, creativeEfficiencyVersion: 1, structuredOutputVersion: 1, evidenceReferenceVersion: 1, creativeRequestJournalVersion: 1 } }, 1);
  assert.equal(calls, 1);
  assert.equal(result.metadata!.timeoutMs, 600000);
  assert.equal(result.metadata!.errorCode, 'AI_PROVIDER_TIMEOUT');
});

test('partial response timeouts retain response-phase diagnostics without a second paid POST', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return { status: 200, headers: new Headers({ 'x-request-id': 'fixture-request-12345' }), text: async () => { throw new RequestTimeoutError(300000); } } as Response;
  });
  const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture-secret', model: 'fixture', maxRetries: 2 });
  const result = await provider.generate({ ...input, parameters: { ...parameters, ...originalPrompt('storyboard', parameters) } });
  assert.equal(calls, 1);
  assert.equal(result.metadata!.phase, 'response');
  assert.equal(result.metadata!.httpStatus, 200);
  assert.equal(typeof result.metadata!.headerDurationMs, 'number');
  assert.equal(result.providerRequestId, 'fixture-request-12345');
});
