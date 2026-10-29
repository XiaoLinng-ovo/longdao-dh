import assert from 'node:assert/strict';
import { test } from 'node:test';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { buildGenerationPrompt } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';
const brief = { name: '白杯', appearance: '白色杯身', facts: ['容量500ml'], prohibitedClaims: '', imageAssetIds: ['10000000-0000-0000-0000-000000000001'] };
const method = { hookPattern: '提问', pacing: '短快', demonstration: '特写', conversion: '查看', reusableTechniques: ['提问'], avoidCopying: ['原场景'] };
const plan = { title: '桌边喝水', creativeConcept: '办公场景', adaptationNotes: '重设场景', shots: [{ durationSeconds: 5, visual: '书桌白杯', videoPrompt: '自然光近景无字无声', voiceover: '桌边放个白杯', sellingPoint: '容量500ml', factIds: [1] }] };
test('new guidance survives plan validation and legacy plans remain valid', () => {
  const guidance = { logicSteps: [{ title: '钩子', timeRange: '00:00-00:05', description: '问题引入' }], productionTips: [{ category: '拍摄', title: '侧光', detail: '窗边侧光展示轮廓' }], musicSuggestion: '轻快器乐', performanceDirection: '自然语速' };
  const saved = validateOriginalPlan({ ...plan, ...guidance, shots: [{ ...plan.shots[0], analysis: '场景共鸣', logicStage: '钩子', subtitle: '500ml', camera: '推近', transition: '硬切', soundEffect: '杯底轻响' }] }, brief);
  assert.deepEqual(saved.logicSteps, guidance.logicSteps);
  assert.deepEqual(saved.productionTips, guidance.productionTips);
  assert.equal(saved.musicSuggestion, guidance.musicSuggestion);
  assert.equal(saved.performanceDirection, guidance.performanceDirection);
  assert.equal(saved.shots[0].analysis, '场景共鸣');
  assert.equal(saved.shots[0].subtitle, '500ml');
  assert.equal(validateOriginalPlan(plan, brief).productionTips, undefined);
});
test('invalid guidance is rejected before persistence', () => {
  assert.throws(() => validateOriginalPlan({ ...plan, productionTips: [{ category: '剪辑', title: '花字' }] }, brief), /detail/);
  assert.throws(() => validateOriginalPlan({ ...plan, logicSteps: 'invalid' }, brief), /logicSteps/);
  assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...plan.shots[0], analysis: '字'.repeat(1201) }] }, brief), /analysis/);
});
test('original prompts request logic, per-shot analysis and specific production tips', () => {
  for (const type of ['storyboard', 'batch-fission']) {
    const prompt = JSON.parse(originalPrompt(type, { productBrief: brief, creativeMethod: method, durationSeconds: 5 }).userPrompt);
    const output = type === 'batch-fission' ? prompt.requiredOutput.variants[0] : prompt.requiredOutput;
    assert.ok(output.logicSteps.length);
    assert.ok(output.productionTips.some((tip: any) => tip.category === '拍摄'));
    assert.ok(output.productionTips.some((tip: any) => tip.category === '剪辑'));
    assert.ok(output.shots[0].analysis);
    assert.match(prompt.instructions, /不得保证爆款/);
  }
});
test('source logic prompt respects sampled evidence and metadata limits', () => {
  const prompt = buildGenerationPrompt({ taskType: 'frame-analysis', parameters: { renderMode: 'ai-original', visualFrames: [{}], analysisEvidence: { analysisBasis: 'video-frames', audioAnalyzed: true, durationSeconds: 5, transcript: { segments: [{ start: 0, end: 5, text: '原音轨' }] } } } });
  assert.match(prompt.userPrompt, /logicSteps/);
  assert.match(prompt.userPrompt, /logicStage/);
  assert.match(prompt.systemPrompt, /不能推断原口播逻辑/);
  assert.match(prompt.systemPrompt, /未采样画面/);
  assert.match(buildGenerationPrompt({ taskType: 'frame-analysis', parameters: {} }).userPrompt, /"logicSteps": \[\]/);
});
