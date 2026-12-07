import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileVideoGenerationPlan, assertVideoGenerationPlan, assertReplannedContent, validateOriginalModelDurations, regroupOriginalPlan, inheritRepairProduction } from '../apps/server/src/infrastructure/original-generation-clips.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { originalPrompt, validateOriginalPlan, type OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import type { AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';

const brief = { name: '杯子', appearance: '白杯黑盖', facts: ['带杯盖'], imageAssetIds: [], prohibitedClaims: '' };
const method = { hookPattern: '提问', pacing: '快剪', demonstration: '开盖', conversion: '查看', reusableTechniques: ['动作演示'], avoidCopying: ['原话'] };
const parameters = { productBrief: brief, creativeMethod: method, videoGenerationModel: 'seedance-2.0', durationSeconds: 15 };
function raw() {
  const shots = Array.from({length: 5}, (_, index) => ({ index: index + 1, durationSeconds: 3,
    visual: '同一木桌上右手拧开杯盖' + index, videoPrompt: '同一木桌上右手拧开杯盖' + index,
    voiceover: ['拿起杯子。', '打开杯盖。', '看看细节。', '合上杯盖。', '放回桌面。'][index], subtitle: ['拿起', '开盖', '细节', '合盖', '放回'][index], sellingPoint: '带杯盖', factIds: [1] }));
  return { title: '杯盖演示', creativeConcept: '同一演示者展示杯盖', adaptationNotes: '独立创作', publishCopy: '看细节', shots, ...originalProductionExample(shots, brief) };
}
function repaired(source: OriginalPlan): OriginalPlan {
  const shots = [[0, 2], [2, 5]].map(([start, end], index) => ({ ...source.shots[start], index: index + 1,
    durationSeconds: (end - start) * 3, voiceover: source.shots.slice(start, end).map(shot => shot.voiceover).join(''),
    subtitle: source.shots.slice(start, end).map(shot => shot.subtitle).join('') }));
  return validateOriginalPlan({ ...source, shots }, brief, '', [], 15);
}

test('Seedance plan requests legal durations without mandating internal cuts', () => {
  const draft = JSON.parse(originalPrompt('storyboard', parameters).userPrompt).requiredOutput;
  delete draft.adaptation;
  const plan = validateOriginalPlan(draft, brief, '', [], 15), execution = compileVideoGenerationPlan([plan], 'seedance-2.0');
  assert.deepEqual(execution.variants[0].clips.map(clip => clip.requestedDurationSeconds), [15]);
  assert.equal(execution.requestCount, 1); assert.equal(execution.totalRequestedSeconds, 15);
  assert.ok(execution.variants[0].clips.every(clip => clip.beats.length >= 1));
  assert.equal(plan.storyTimeline!.beats.length, 1);
  assert.deepEqual(plan.storyTimeline!.beats[0].range, { startSeconds: 0, endSeconds: 15 });
  assert.equal(execution.quoteStatus, 'not-requested');
  assert.doesNotThrow(() => assertVideoGenerationPlan(JSON.parse(JSON.stringify(execution)), [plan], 'seedance-2.0'));
  assert.throws(() => assertVideoGenerationPlan(execution, [plan], 'seedance-2.5'), /确认后已变化/);
  const changed = structuredClone(execution); changed.variants[0].clips[0].requestedDurationSeconds = 6;
  assert.throws(() => assertVideoGenerationPlan(changed, [plan], 'seedance-2.0'), /确认后已变化/);
  assert.throws(() => validateOriginalModelDurations([plan], ''), /缺少实际视频模型/);
});

test('invalid three-second model shots are corrected before fact audit, not silently extended or discarded', async () => {
  const source = validateOriginalPlan(raw(), brief), next = repaired(source);
  let calls = 0, audits = 0;
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, async generate(request) {
    calls++;
    if (calls === 2) assert.match(JSON.parse(String(request.parameters.userPrompt)).validationFeedback, /不支持 3 秒.*2-3秒/s);
    return { status: 'succeeded', outputReferences: { structured: calls === 1 ? source : next } };
  }};
  const result = await generateOriginalPlans(provider, { taskId: 'fixture', workspaceId: 'fixture', taskType: 'storyboard', inputReferences: {}, parameters }, 1,
    [], undefined, undefined, async candidate => { audits++; return candidate as OriginalPlan; });
  assert.equal(result.status, 'succeeded'); assert.equal(calls, 2); assert.equal(audits, 1);
  assert.deepEqual(source.shots.map(shot => shot.durationSeconds), [3, 3, 3, 3, 3]);
  assert.deepEqual(next.shots.map(shot => shot.durationSeconds), [6, 9]);
  assert.doesNotThrow(() => assertReplannedContent(source, next));
});

test('historical 3s shots regroup locally with no new storyboard request and preserve every action, caption and identity', async () => {
  const source = validateOriginalPlan(raw(), brief), before = structuredClone(source);
  let audits = 0;
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, async generate() {
    assert.fail('A feasible duration repair must not ask the model to copy the whole story again');
  }};
  const result = await generateOriginalPlans(provider, { taskId: 'fixture', workspaceId: 'fixture', taskType: 'storyboard', inputReferences: {},
    parameters: { ...parameters, storyboardRepairSource: { variants: [source] } } }, 1, [], undefined, undefined,
    async candidate => { audits++; return candidate as OriginalPlan; });
  const plan = result.outputReferences!.structured as OriginalPlan;
  assert.equal(result.status, 'succeeded'); assert.equal(audits, 1);
  assert.deepEqual(plan.shots.map(shot => shot.durationSeconds), [15]);
  assert.deepEqual(plan.creativeBible, source.creativeBible);
  assert.deepEqual(plan.storyTimeline, source.storyTimeline);
  assert.equal(plan.shots.map(shot => shot.voiceover).join(''), source.shots.map(shot => shot.voiceover).join(''));
  assert.equal(plan.shots.map(shot => shot.subtitle).join(''), source.shots.map(shot => shot.subtitle).join(''));
  assert.deepEqual(plan.shots.flatMap(shot => shot.productionContext!.beats.map(beat => beat.action)), source.storyTimeline!.beats.map(beat => beat.action));
  assert.equal(plan.continuityContracts?.length, 0);
  assert.deepEqual(source, before);
});

test('repair works without a fact-audit callback and regenerates continuity defaults for the new boundaries', async () => {
  const source = validateOriginalPlan(raw(), brief);
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, async generate() { assert.fail('No model call'); }};
  const result = await generateOriginalPlans(provider, { taskId: 'fixture', workspaceId: 'fixture', taskType: 'storyboard', inputReferences: {},
    parameters: { ...parameters, storyboardRepairSource: { variants: [source] } } }, 1);
  const plan = result.outputReferences!.structured as OriginalPlan;
  assert.deepEqual(plan.shots.map(shot => shot.durationSeconds), [15]);
  assert.equal(plan.continuityContracts!.length, 0);
});

test('LLM repair drafts inherit authoritative shared documents instead of requiring exact metadata reproduction', () => {
  const source = validateOriginalPlan(raw(), brief), next = repaired(source);
  for (const value of [undefined, {}, { ...source.creativeBible, id: 'different-model-generated-id', revision: 9, globalVisualAnchor: 'rewritten setting' }]) {
    const draft = { ...next, creativeBible: value, storyTimeline: { beats: [] } };
    const inherited = inheritRepairProduction(draft, source);
    const checked = validateOriginalPlan(inherited, brief, '', [], 15);
    assert.doesNotThrow(() => assertReplannedContent(source, checked));
    assert.deepEqual(checked.creativeBible, source.creativeBible);
    assert.deepEqual(checked.storyTimeline, source.storyTimeline);
  }
});

test('local repair does not merge across environments or silently discard structured director controls', () => {
  const source = validateOriginalPlan(raw(), brief);
  const changed = structuredClone(source);
  changed.shots.forEach((shot, index) => { shot.productionContext!.environmentId = 'room-' + index; });
  assert.equal(regroupOriginalPlan(changed, 'seedance-2.0', brief), undefined);
  const directed = structuredClone(source);
  directed.shots[0].shotPlan = {} as any;
  assert.equal(regroupOriginalPlan(directed, 'seedance-2.0', brief), undefined);
});

test('repair cannot lose speech, subtitles, facts, identity or cut a sentence or action in half', () => {
  const source = validateOriginalPlan(raw(), brief), next = repaired(source);
  for (const mutate of [
    (plan: OriginalPlan) => { plan.shots[0].voiceover = '新口播'; },
    (plan: OriginalPlan) => { plan.shots[0].subtitle = ''; },
    (plan: OriginalPlan) => { plan.shots.forEach(shot => { shot.factIds = []; }); },
    (plan: OriginalPlan) => { plan.creativeBible!.globalVisualAnchor = '另一个背景'; },
    (plan: OriginalPlan) => { plan.shots[0].durationSeconds = 5; plan.shots[1].durationSeconds = 10; },
    (plan: OriginalPlan) => { plan.shots[0].voiceover += plan.shots[1].voiceover.slice(0, 1); plan.shots[1].voiceover = plan.shots[1].voiceover.slice(1); },
  ]) { const changed = structuredClone(next); mutate(changed); assert.throws(() => assertReplannedContent(source, changed)); }
});

test('illegal completed checkpoints are blocked without another provider request', async () => {
  const source = validateOriginalPlan(raw(), brief);
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, async generate() { assert.fail('Must not spend again on invalid completed checkpoint'); } };
  await assert.rejects(() => generateOriginalPlans(provider, { taskId: 'fixture', workspaceId: 'fixture', taskType: 'storyboard', inputReferences: {}, parameters }, 1, [source]), /不支持 3 秒/);
});

test('illegal Seedance duration is rejected before quote or paid video POST', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('No network permitted'); });
  await assert.rejects(() => generateOriginalClip({ config: { model: 'seedance-2.0', baseUrl: 'https://fixture.invalid', apiKey: 'fixture', size: '720x1280', durationSeconds: 15 }, seconds: 3,
    prompt: 'fixture', reference: Buffer.from('fixture'), onSubmitted: async () => assert.fail('Must not submit') }), { code: 'VIDEO_DURATION_UNSUPPORTED' });
  assert.equal(calls, 0);
});
