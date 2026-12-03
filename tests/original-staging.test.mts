import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditFissionFacts, factAuditVersion, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import { originalPrompt, validateOriginalPlan, type OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalStagingPolicy } from '../apps/server/src/infrastructure/original-staging.ts';
import { originalShotPrompt } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';

const brief = { name: '条纹毛衣', facts: ['圆领条纹款'], appearance: '颜色、版型和条纹与商品图一致', prohibitedClaims: '', imageAssetIds: [] };
const method = { hookPattern: '细节开场', pacing: '自然切镜', demonstration: '商品到上身', conversion: '展示', reusableTechniques: ['商品特写'], avoidCopying: ['原片人物身份'] };
const input: AiGenerateInput = { taskId: 't', workspaceId: 'w', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {}, parameters: { productBrief: brief, creativeMethod: method, durationSeconds: 10 } };
const evidence = fissionImageEvidence([{ bytes: Buffer.from('fixture image'), mimeType: 'image/jpeg' }]);
const mixed: OriginalPlan = {
  title: '从商品细节到上身', creativeConcept: '两个独立镜头展示同款毛衣', adaptationNotes: '新人物与场景',
  performanceDirection: '第1镜头无出镜人物，隐藏支撑展示；第2镜头为新创作的模特上身，动作自然。',
  shots: [
    { index: 1, durationSeconds: 5, visual: '无人物，隐藏支撑展示同款圆领条纹毛衣', videoPrompt: '同款毛衣以隐藏支撑展示，开场商品居中，缓推至领口细节结束，无人物', voiceover: '先看圆领条纹', sellingPoint: '圆领条纹款', factIds: [1], camera: '正面缓推特写', transition: '以领口细节匹配切到第2镜头模特上身的领口，再拉开景别' },
    { index: 2, durationSeconds: 5, visual: '新创作的模特穿着同款毛衣展示', videoPrompt: '新创作的模特穿着同款毛衣，领口特写开场，保持商品居中及相近光线，缓拉至半身，自然转身后站定结束', voiceover: '再看上身搭配', sellingPoint: '圆领条纹款', factIds: [1], camera: '领口特写拉至半身', transition: '承接上一镜头的领口构图，正常切镜，不在镜头内瞬间穿衣' },
  ],
};
function fixture(generate: AiProvider['generate']): AiProvider {
  return { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, generate };
}
const success = (structured: unknown) => ({ status: 'succeeded' as const, outputReferences: { structured } });
const approved = { approved: true, issues: [] };

test('generation and audit share per-shot staging rules and invalidate old audit caches', async () => {
  const prompt = originalPrompt('storyboard', input.parameters);
  assert.ok(prompt.systemPrompt.includes(originalStagingPolicy));
  const data = JSON.parse(prompt.userPrompt);
  assert.match(data.videoGeneration.segmentation.instructions, /可从无模特商品展示自然切到模特上身/);
  assert.equal(data.videoGeneration.segmentation.transitionMode, 'cut');
  assert.match(data.requiredOutput.performanceDirection, /按镜头说明/);
  await auditFissionFacts(fixture(async request => {
    assert.ok(String(request.parameters.systemPrompt).includes(originalStagingPolicy));
    assert.deepEqual(JSON.parse(String(request.parameters.userPrompt)).plan, mixed);
    return success(approved);
  }), input, brief, mixed, [], evidence);
  assert.equal(factAuditVersion, 7);
});

test('product-only and model-wearing shots pass the generation audit path unchanged without another creation', async () => {
  let creations = 0, reviews = 0;
  const completed: unknown[][] = [];
  const source = { ...mixed, ...originalProductionExample(mixed.shots, brief) };
  const creator = fixture(async () => { creations++; return success(source); });
  const reviewer = fixture(async () => { reviews++; return success(approved); });
  const result = await generateOriginalPlans(creator, input, 1, [], undefined, async values => { completed.push(values); }, async candidate => {
    const validated = validateOriginalPlan(candidate, brief, '', [], 10);
    return auditFissionFacts(reviewer, input, brief, validated, [], evidence);
  });
  const checked = validateOriginalPlan(source, brief, '', [], 10);
  assert.equal(creations, 1);
  assert.equal(reviews, 1);
  assert.deepEqual(result.outputReferences?.structured, checked);
  assert.deepEqual(completed, [[checked]]);
  assert.equal(mixed.shots[0].visual.includes('无人物'), true);
  assert.equal(mixed.shots[1].visual.includes('模特穿着'), true);
});

test('mixed staging also passes duration adaptation review without waiving its other dimensions', async () => {
  const adapted = validateOriginalPlan({ ...mixed, adaptation: {
    strategyVersion: 1, sourceDurationSeconds: 38, targetDurationSeconds: 10, coreObjective: '展示同款毛衣从细节到上身', selectedFactIds: [1], retainedMethods: ['demonstration'],
    omittedMethods: [{ method: 'hookPattern', reason: 'time-budget' }, { method: 'pacing', reason: 'optional-expression' }, { method: 'conversion', reason: 'time-budget' }],
    actionOutline: [{ shotIndex: 1, action: '商品领口缓推特写' }, { shotIndex: 2, action: '模特上身自然转身后站定' }],
  } }, brief, '', [], 10);
  const contentReview = { requiredFit: true, actionFeasible: true, narrativeComplete: true, readable: true, planConsistent: true };
  const result = await auditFissionFacts(fixture(async request => {
    assert.match(String(request.parameters.systemPrompt), /planConsistent/);
    assert.ok(String(request.parameters.systemPrompt).includes(originalStagingPolicy));
    return success({ ...approved, contentReview });
  }), input, brief, adapted, [], evidence);
  assert.deepEqual(result, adapted);
  await assert.rejects(() => auditFissionFacts(fixture(async () => success({ ...approved, contentReview: { ...contentReview, actionFeasible: false } })), input, brief, adapted, [], evidence), { code: 'FISSION_FACT_CHECK_FAILED' });
});

test('an actual within-shot model versus empty-support conflict still rejects without silent staging edits', async () => {
  const contradictory = structuredClone(mixed);
  contradictory.performanceDirection = '全片无出镜人物';
  contradictory.shots[1].videoPrompt = '使用隐藏支撑撑起空衣，画面没有人物';
  const before = structuredClone(contradictory);
  let reviews = 0;
  await assert.rejects(() => auditFissionFacts(fixture(async () => {
    reviews++;
    return success({ approved: false, issues: ['第2镜头画面要求模特上身，但同镜头提示词要求空衣无人物，请统一第2镜头提示词和全片表演设定'] });
  }), input, brief, contradictory, [], evidence, { allowVisualAdjustment: true }), { code: 'FISSION_FACT_CHECK_FAILED' });
  assert.equal(reviews, 1);
  assert.deepEqual(contradictory, before);
  assert.match(originalStagingPolicy, /明确适用于全片的无人物设定仍须与所有镜头一致/);
});

test('explicit user-wide model prohibitions remain binding and are sent to the auditor and video model', async () => {
  const restricted = { ...brief, prohibitedClaims: '全片禁止模特出镜' };
  assert.match(originalStagingPolicy, /用户明确提供的全片禁止人物、禁止模特或其他限制始终有效/);
  await assert.rejects(() => auditFissionFacts(fixture(async request => {
    assert.equal(JSON.parse(String(request.parameters.userPrompt)).prohibitedClaims, restricted.prohibitedClaims);
    return success({ approved: false, issues: ['第2镜头模特出镜违反用户的全片禁止模特要求'] });
  }), input, restricted, mixed, [], evidence), { code: 'FISSION_FACT_CHECK_FAILED' });
  const submitted = JSON.parse(originalShotPrompt(mixed.shots[1], restricted, false));
  assert.equal(submitted.product.prohibitedClaims, restricted.prohibitedClaims);
  assert.match(submitted.instruction, /User-specified prohibitions remain binding/);
});

test('independent video requests retain each shot staging, framing and editorial guidance', () => {
  const first = JSON.parse(originalShotPrompt(mixed.shots[0], brief, false));
  const second = JSON.parse(originalShotPrompt(mixed.shots[1], brief, false));
  for (const [index, prompt] of [first, second].entries()) {
    assert.equal(prompt.scene, mixed.shots[index].videoPrompt);
    assert.equal(prompt.visual, mixed.shots[index].visual);
    assert.equal(prompt.camera, mixed.shots[index].camera);
    assert.equal(prompt.transition, mixed.shots[index].transition);
    assert.match(prompt.instruction, /does not prohibit a new model wearing that same product/);
    assert.match(prompt.instruction, /not a guaranteed seamless transformation/);
    assert.match(prompt.instruction, /No subtitles, text overlays, logos added, dialogue or voiceover/);
    assert.deepEqual(prompt.product.facts, brief.facts);
  }
  const minimal = { ...mixed.shots[0], camera: undefined, transition: undefined };
  const prompt = JSON.parse(originalShotPrompt(minimal, brief, false));
  assert.equal('camera' in prompt, false);
  assert.equal('transition' in prompt, false);
});

test('tail-reference continuation still preserves the predecessor instead of silently switching to independent staging', () => {
  const prompt = JSON.parse(originalShotPrompt(mixed.shots[1], brief, true));
  assert.match(prompt.instruction, /actual last decoded frame/);
  assert.match(prompt.instruction, /Continue its subject, clothing, pose, composition, lighting and motion/);
  assert.match(prompt.instruction, /Do not introduce an abrupt appearance or instant dressing/);
  assert.doesNotMatch(prompt.instruction, /do not inherit product-only staging/);
});
