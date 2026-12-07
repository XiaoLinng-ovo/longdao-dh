import { compileSavedStoryboard } from '../apps/server/src/infrastructure/original-execution.ts';
import { referenceCreativeSnapshot } from '../apps/server/src/modules/reference-analysis-rollout.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReferenceExpressionEvidence, selectReferenceAdaptation } from '../apps/server/src/infrastructure/reference-expression-blueprint.ts';
import { adaptationDimensions, adaptationSubject, readModelAdaptationReview } from '../apps/server/src/infrastructure/reference-adaptation-plan.ts';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import { buildPromptParameters } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';
import { recreationDirections, referenceStylePolicy } from '../apps/server/src/infrastructure/recreation-policy.ts';
const brief = { name: '杯子', appearance: '以商品图为准', facts: ['带杯盖'], prohibitedClaims: '', imageAssetIds: [] };
const source = { durationSeconds: 40, shotMatches: [{ sourceStartSeconds: 0, sourceEndSeconds: 40, visual: '先看到杯盖，再揭示杯身', visualObservations: { camera: { status: 'uncertain', description: '高速环绕' }, action: { status: 'sample-supported', description: '展示杯盖' } } }], transcript: { text: '先看这里，再看完整商品。' } };
const parameters = { renderMode: 'ai-original', referenceAdaptationVersion: 1, creativePolicyVersion: 1, productBrief: brief, creativeMethod: { hookPattern: '先局部后整体', pacing: '揭示', demonstration: '观察结构', conversion: '看细节', reusableTechniques: ['揭示'], avoidCopying: ['原片人物'] }, durationSeconds: 8, videoGenerationModel: 'seedance-2.0', sourceEvidence: source, creativeInstructions: { user: '留悬念，不要叫卖', system: '' } };
const input = { workspaceId: 'fixture', taskId: 'adaptation-fixture', taskType: 'storyboard', inputReferences: {}, parameters };
const evidence = () => buildReferenceExpressionEvidence(source);
function concepts() {
  return { mechanisms: [{ id: 'm1', function: '局部揭示', relationship: '先隐去整体，后展示结构', interpretation: '可能引发好奇，不是因果保证', evidence: [{ observationId: 'shot-1', quote: '先看到杯盖，再揭示杯身' }] }], concepts: ['结构悬念','开盖对照','第一视角观察'].map(angle => ({ angle, hook: '先看局部', demonstration: '展示目标杯盖', payoff: '看到完整杯子', factIds: [1], whyItFitsProduct: '以杯盖结构承接参考的揭示关系', mappings: [{ mechanismId: 'm1', decision: 'replace', reason: '原片内容替换成当前杯子的真实结构', productFactIds: [1], expression: '先杯盖细节后完整杯身' }] })), selectedIndex: 0, selectionReason: '结构悬念最贴合本商品和用户不叫卖的要求' };
}
function draft() {
  const plan = JSON.parse(originalPrompt('storyboard', parameters).userPrompt).requiredOutput;
  delete plan.adaptation;
  plan.shots.forEach((shot: any) => { shot.voiceover = '先看这里'; shot.visual = '展示目标杯盖'; });
  plan.timelineTrace = plan.storyTimeline.beats.map((beat: any) => ({ beatId: beat.id, mechanismIds: ['m1'], audienceChange: '从局部认出完整杯盖结构', audioVisualRelation: '画面揭示，口播保留悬念' }));
  return plan;
}
function checked() {
  const value = draft();
  value.referenceAdaptation = { ...selectReferenceAdaptation(concepts(), evidence(), 1), timelineTrace: value.timelineTrace };
  return validateOriginalPlan(value, brief, '', [], 8);
}
function reviewed(plan: any, failed: string[] = []) {
  return { ...plan, referenceAdaptation: { ...plan.referenceAdaptation, review: { subject: adaptationSubject(plan), checks: adaptationDimensions.map(dimension => ({ dimension, passed: !failed.includes(dimension), reason: failed.includes(dimension) ? '此处需要更明确的揭示关系' : '关系已落地', evidence: ['展示目标杯盖'] })) } } };
}
test('saved historical scene, costume and mood reach adaptation evidence without becoming direct observations', () => {
  const result = buildReferenceExpressionEvidence({ ...source, referenceUnderstanding: {
    scene: '古装室内场景，木质窗格与圆桌', person: '红金服饰人物与浅衣人物互动', mood: '古装轻喜剧式的夸张表情', providerSecret: 'SECRET_SENTINEL',
  } });
  for (const dimension of ['scene', 'person', 'mood']) {
    const item = result.observations.find(item => item.id === 'style-' + dimension);
    assert.ok(item); assert.equal(item.modality, 'narrative');
  }
  assert.ok(!JSON.stringify(result).includes('SECRET_SENTINEL'));
});
test('observed costume and setting style is protected in concept and executable storyboard prompts', async () => {
  const requests: any[] = [];
  const provider = { generate: async (request: any) => { requests.push(request); return { status: 'succeeded', outputReferences: { structured: request.taskType === 'creative-screening' ? concepts() : draft() } }; } };
  await generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async plan => reviewed(plan));
  assert.ok(requests[0].parameters.systemPrompt.includes(referenceStylePolicy));
  assert.ok(requests[1].parameters.systemPrompt.includes(referenceStylePolicy));
  const script = JSON.parse(requests[1].parameters.userPrompt);
  assert.match(script.referenceStyleInstruction, /shots.visual与shotPlan/);
  assert.match(recreationDirections.structure.preserve, /时代感、服饰类型/);
  assert.match(referenceStylePolicy, /用户明确要求更换风格/);
  assert.match(referenceStylePolicy, /未观察到.*保持未知/);
});
test('reference connection failures cannot be retained as successful drafts after bounded repairs', async () => {
  let scripts = 0;
  const provider = { generate: async (request: any) => { if (request.taskType !== 'creative-screening') scripts++; return { status: 'succeeded', outputReferences: { structured: request.taskType === 'creative-screening' ? concepts() : draft() } }; } };
  await assert.rejects(generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async plan => reviewed(plan, ['referenceConnection'])), { code: 'REFERENCE_ADAPTATION_MISMATCH' });
  assert.equal(scripts, 3);
});
test('efficient creation still repairs and rejects reference style mismatches within the script budget', async () => {
  let scripts = 0;
  const provider = { generate: async (request: any) => { if (request.taskType !== 'creative-screening') scripts++; return { status: 'succeeded', outputReferences: { structured: request.taskType === 'creative-screening' ? concepts() : draft() } }; } };
  const efficientInput = { ...input, parameters: { ...parameters, structuredOutputVersion: 1, evidenceReferenceVersion: 1, creativeEfficiencyVersion: 1 } };
  await assert.rejects(generateOriginalPlans(provider as any, efficientInput, 1, [], undefined, undefined, async plan => reviewed(plan, ['referenceConnection'])), { code: 'REFERENCE_ADAPTATION_MISMATCH' });
  assert.equal(scripts, 3);
});
test('new creative tasks are enabled independently of reference analysis rollout and can be rolled back', () => {
  const previous = process.env.REFERENCE_ADAPTATION_ENABLED;
  try {
    delete process.env.REFERENCE_ADAPTATION_ENABLED;
    assert.deepEqual(referenceCreativeSnapshot(), { referenceAdaptationVersion: 1, creativePolicyVersion: 1, directorPlanVersion: 1, scriptExpressivenessVersion: 1, draftFirstVersion: 1, structuredOutputVersion: 1, generationContractVersion: 1, evidenceReferenceVersion: 1, creativeEfficiencyVersion: 1, copywritingPolicyVersion: 1 });
    process.env.REFERENCE_ADAPTATION_ENABLED = 'false';
    assert.deepEqual(referenceCreativeSnapshot(), {});
  } finally { if (previous === undefined) delete process.env.REFERENCE_ADAPTATION_ENABLED; else process.env.REFERENCE_ADAPTATION_ENABLED = previous; }
});
test('reference evidence excludes uncertain motion and marks sampled/partial observations honestly', () => {
  const value = evidence();
  assert.equal(value.status, 'partial');
  assert.ok(!JSON.stringify(value).includes('高速环绕'));
  assert.ok(JSON.stringify(value).includes('展示杯盖'));
  assert.equal(value.observations[0].end, 40);
  assert.throws(() => buildReferenceExpressionEvidence({}), { code: 'REFERENCE_ADAPTATION_EVIDENCE_REQUIRED' });
});
test('structured generation rollout is captured only for new creative tasks and can be disabled independently', () => {
  const previous=process.env.STRUCTURED_GENERATION_ENABLED,reference=process.env.REFERENCE_ADAPTATION_ENABLED;
  try {
    delete process.env.REFERENCE_ADAPTATION_ENABLED;
    process.env.STRUCTURED_GENERATION_ENABLED='false';
    const legacy=referenceCreativeSnapshot();
    assert.equal(legacy.structuredOutputVersion,undefined);
    assert.equal(legacy.creativePolicyVersion,1);
    delete process.env.STRUCTURED_GENERATION_ENABLED;
    assert.equal(referenceCreativeSnapshot().structuredOutputVersion,1);
    assert.equal(legacy.structuredOutputVersion,undefined,'a previously captured snapshot must not be upgraded');
  } finally {
    if(previous===undefined)delete process.env.STRUCTURED_GENERATION_ENABLED;else process.env.STRUCTURED_GENERATION_ENABLED=previous;
    if(reference===undefined)delete process.env.REFERENCE_ADAPTATION_ENABLED;else process.env.REFERENCE_ADAPTATION_ENABLED=reference;
  }
});
test('selection requires exact attributed quotes, target facts and actual mechanism decisions', () => {
  assert.equal(selectReferenceAdaptation(concepts(), evidence(), 1).selectionReason, concepts().selectionReason);
  const badQuote = concepts(); badQuote.mechanisms[0].evidence[0].quote = '不存在的观察';
  assert.throws(() => selectReferenceAdaptation(badQuote, evidence(), 1), { code: 'REFERENCE_ADAPTATION_INVALID' });
  const badFact = concepts(); badFact.concepts[0].mappings[0].productFactIds = [2];
  assert.throws(() => selectReferenceAdaptation(badFact, evidence(), 1));
  const duplicate = concepts(); duplicate.concepts[1].angle = ' 结构 悬念 ';
  assert.throws(() => selectReferenceAdaptation(duplicate, evidence(), 1));
  const omitted = concepts(); omitted.concepts[0].mappings[0].decision = 'omit';
  assert.throws(() => selectReferenceAdaptation(omitted, evidence(), 1));
});
test('timeline trace survives validation, rejects missing mechanisms and invalidates review after edits', () => {
  const plan = checked();
  const audited = validateOriginalPlan(reviewed(plan), brief, '', [], 8);
  assert.ok(audited.referenceAdaptation!.review);
  assert.deepEqual(validateOriginalPlan(audited, brief, '', [], 8), audited);
  const reordered = (value: any): any => Array.isArray(value) ? value.map(reordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reordered(value[key])])) : value;
  assert.deepEqual(validateOriginalPlan(reordered(audited), brief, '', [], 8), audited, 'JSONB key ordering cannot invalidate evidence or current reviews');
  const savedEdit = compileSavedStoryboard({ variants: [audited] }, { variants: [audited] });
  assert.equal(savedEdit.variants[0].referenceAdaptation!.review, undefined, 'manual save never displays prior generated review as current');
  const tampered = structuredClone(audited); tampered.referenceAdaptation!.selected.angle = '伪造来源';
  assert.throws(() => compileSavedStoryboard(tampered, audited), { code: 'REFERENCE_ADAPTATION_SOURCE_CHANGED' });
  const omittedMetadata = structuredClone(audited); delete omittedMetadata.referenceAdaptation;
  assert.deepEqual(compileSavedStoryboard(omittedMetadata, audited).referenceAdaptation, savedEdit.variants[0].referenceAdaptation, 'old editors cannot silently remove provenance');
  audited.shots[0].voiceover = '再看这里';
  assert.equal(validateOriginalPlan(audited, brief, '', [], 8).referenceAdaptation!.review, undefined);
  const bad = checked(); bad.referenceAdaptation!.timelineTrace[0].mechanismIds = [];
  assert.throws(() => validateOriginalPlan(bad, brief), { code: 'REFERENCE_ADAPTATION_INVALID' });
});
test('new pipeline fails missing reference before any paid request', async () => {
  let calls = 0;
  await assert.rejects(generateOriginalPlans({ generate: async () => { calls++; throw Error('paid'); } } as any, { ...input, parameters: { ...parameters, sourceEvidence: {} } }, 1), { code: 'REFERENCE_ADAPTATION_EVIDENCE_REQUIRED' });
  assert.equal(calls, 0);
});
test('new pipeline uses one combined concept request and expands selected reference adaptation', async () => {
  const calls: any[] = [];
  const provider = { generate: async (request: any) => { calls.push(request); return { status: 'succeeded', outputReferences: { structured: request.taskType === 'creative-screening' ? concepts() : draft() } }; } };
  const requiredFacts=['防臭、舒适、透气、不掉跟'];
  const result = await generateOriginalPlans(provider as any, {...input,parameters:{...input.parameters,requiredFacts}}, 1, [], undefined, undefined, async plan => reviewed(plan));
  assert.equal(calls.length, 2);
  const conceptPrompt = JSON.parse(calls[0].parameters.userPrompt), scriptPrompt = JSON.parse(calls[1].parameters.userPrompt);
  for (const data of [conceptPrompt,scriptPrompt]) {
    assert.deepEqual(data.generationRequirements.requirements,requiredFacts);
    assert.equal(data.generationRequirements.verifiedProductFacts,false);
  }
  assert.match(calls[0].parameters.systemPrompt,/不按字面相等/);
  assert.equal(conceptPrompt.creativeInstructions.user, '留悬念，不要叫卖');
  assert.ok(conceptPrompt.referenceEvidence.observations.length);
  assert.equal(scriptPrompt.referenceAdaptation.selected.angle, '结构悬念');
  assert.equal(scriptPrompt.referenceContext, undefined);
  assert.ok(scriptPrompt.referenceTimelineInstruction.includes('原片时间'));
  assert.equal(scriptPrompt.videoGeneration.segmentation, undefined, 'the cheapest duration proposal must not anchor the creative timeline');
  assert.ok(scriptPrompt.requiredOutput.storyTimeline.beats[0].camera.movement.includes('|'), 'schema camera is an option set, not the default static style');
  assert.ok(scriptPrompt.requiredOutput.timelineTrace.length);
  const plan = result.outputReferences!.structured as any;
  assert.equal(plan.referenceAdaptation.timelineTrace[0].beatId, plan.storyTimeline.beats[0].id);
  assert.equal(plan.storyTimeline.durationSeconds, 8);
  assert.equal(plan.referenceAdaptation.evidence.observations[0].end, 40);
});
test('bounded quality repair includes complete previous draft and returns best audited script with warnings', async () => {
  const requests: any[] = []; let audits = 0;
  const provider = { generate: async (request: any) => { requests.push(request); return { status: 'succeeded', outputReferences: { structured: request.taskType === 'creative-screening' ? concepts() : draft() } }; } };
  const result = await generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async plan => { audits++; return reviewed(plan, audits === 2 ? ['progression'] : ['progression', 'audioVisualRelation']); });
  assert.equal(requests.length, 4); assert.equal(audits, 3);
  const retry = JSON.parse(requests[2].parameters.userPrompt);
  assert.ok(retry.repair.previousDraft.storyTimeline.beats.length);
  assert.ok(retry.repair.previousDraft.referenceAdaptation);
  assert.equal(retry.repair.protectedRequirements.creativeInstructions.user, '留悬念，不要叫卖');
  assert.ok(retry.repair.issues.length);
  const plan = result.outputReferences!.structured as any;
  assert.equal(plan.referenceAdaptation.review.checks.filter((c: any) => !c.passed).length, 1);
  assert.ok(plan.claimWarnings.some((s: string) => s.includes('参考适配建议')));
});
test('a failed final repair retains an earlier factual and technical pass, but unavailable audit never becomes success', async () => {
  let scripts = 0;
  const provider = { generate: async (request: any) => { if (request.taskType === 'creative-screening') return { status: 'succeeded', outputReferences: { structured: concepts() } }; scripts++; return { status: 'succeeded', outputReferences: { structured: scripts === 3 ? { title: 'invalid' } : draft() } }; } };
  const result = await generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async plan => reviewed(plan, ['progression']));
  assert.equal(scripts, 3); assert.ok((result.outputReferences!.structured as any).referenceAdaptation.review);
  assert.ok((result.metadata!.creativeWarnings as string[]).some(s => s.includes('最后一轮')));
  await assert.rejects(generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async () => { throw Object.assign(Error('审核不可用'), { code: 'FISSION_FACT_CHECK_UNAVAILABLE' }); }), { code: 'FISSION_FACT_CHECK_UNAVAILABLE' });
});
test('saved pending script reuses reference selection and audit without submitting another script', async () => {
  let calls = 0;
  const checkpoint = { saved: { index: 0, evidenceFingerprint: evidence().fingerprint, result: concepts() }, save: async () => { throw Error('should reuse'); } };
  const provider = { generate: async () => { calls++; throw Error('must not resubmit'); } };
  const result = await generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async plan => reviewed(plan), checked(), undefined, checkpoint);
  assert.equal(calls, 0); assert.equal(result.status, 'succeeded');
});
test('a boundary-only repair reuses the protected reference concept instead of paying for another selection', async () => {
  let calls = 0;
  const provider = { generate: async () => { calls++; throw Error('no new concept or script needed for local regrouping'); } };
  const result = await generateOriginalPlans(provider as any, { ...input, parameters: { ...parameters, storyboardRepairSource: { variants: [checked()] } } }, 1, [], undefined, undefined, async plan => reviewed(plan));
  assert.equal(calls, 0); assert.equal(result.status, 'succeeded');
  assert.equal((result.outputReferences!.structured as any).referenceAdaptation.selected.angle, '结构悬念');
});
test('factual failure is never promoted to a usable creative draft; unknown requests are not retried', async () => {
  let calls = 0;
  const provider = { generate: async (request: any) => { calls++; return { status: 'succeeded', outputReferences: { structured: request.taskType === 'creative-screening' ? concepts() : draft() } }; } };
  await assert.rejects(generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async () => { throw Object.assign(Error('事实错误'), { code: 'FISSION_FACT_CHECK_FAILED' }); }), { code: 'FISSION_FACT_CHECK_FAILED' });
  assert.equal(calls, 4);
  let unknown = 0;
  await assert.rejects(generateOriginalPlans({ generate: async () => { unknown++; throw Object.assign(Error('未知提交'), { code: 'CREATIVE_REQUEST_UNCERTAIN' }); } } as any, input, 1), { code: 'CREATIVE_REQUEST_UNCERTAIN' });
  assert.equal(unknown, 1);
});
test('saved concept checkpoint is reused and malformed saved selection cannot fall back to free creation', async () => {
  let calls = 0;
  const provider = { generate: async () => { calls++; return { status: 'succeeded', outputReferences: { structured: draft() } }; } };
  const checkpoint = { saved: { index: 0, evidenceFingerprint: evidence().fingerprint, result: concepts() }, save: async () => { throw Error('should reuse'); } };
  await generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, async plan => reviewed(plan), undefined, undefined, checkpoint);
  assert.equal(calls, 1);
  await assert.rejects(generateOriginalPlans(provider as any, input, 1, [], undefined, undefined, undefined, undefined, undefined, { ...checkpoint, saved: { ...checkpoint.saved, result: {} } }), { code: 'REFERENCE_ADAPTATION_INVALID' });
  assert.equal(calls, 1);
});
test('reference review accepts escaped script text but not JSON syntax or cross-field evidence', () => {
  for (const quote of ['first\nsecond', 'say "hello"', 'first\tsecond', 'C:\\clips\\new']) {
    const value=Object.fromEntries(adaptationDimensions.map(key=>[key,{passed:true,reason:'grounded',evidence:[quote]}]));
    for (const script of [{shots:[{voiceover:quote}]},{storyTimeline:{beats:[{action:quote}]}}]) {
      assert.ok(readModelAdaptationReview(value,script));
    }
  }
  const script={shots:[{voiceover:'first\r\nsecond',visual:'separate'}]};
  for (const quote of ['first\nsecond', 'voiceover', 'secondseparate', '"voiceover":"first']) {
    const value=Object.fromEntries(adaptationDimensions.map(key=>[key,{passed:true,reason:'grounded',evidence:[quote]}]));
    if (quote==='first\nsecond') assert.ok(readModelAdaptationReview(value,script));
    else assert.throws(()=>readModelAdaptationReview(value,script),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
  }
});

test('reference review quotes must come from actual timeline/shots, not blueprint rationales', async () => {
  const plan = checked();
  const valid = Object.fromEntries(adaptationDimensions.map(key => [key, { passed: true, reason: '关系成立', evidence: ['展示目标杯盖'] }]));
  assert.ok(readModelAdaptationReview(valid, plan));
  const invalid = { ...valid, progression: { passed: true, reason: '好', evidence: ['可能引发好奇，不是因果保证'] } };
  assert.throws(() => readModelAdaptationReview(invalid, plan), { code: 'FISSION_FACT_CHECK_UNAVAILABLE' });
  const result = await auditFissionFacts({ generate: async (request: any) => {
    assert.ok(request.parameters.systemPrompt.includes(referenceStylePolicy));
    assert.match(request.parameters.systemPrompt, /referenceConnection.passed设为false/);
    return { status: 'succeeded', outputReferences: { structured: { approved: true, issues: [], warnings: [], referenceAdaptationReview: valid } } };
  } } as any, input, brief, plan, [], fissionImageEvidence([{ bytes: Buffer.from('image-fixture'), mimeType: 'image/png' }]));
  assert.ok(result.referenceAdaptation!.review);
});
test('user instructions remain structured for original generation', () => {
  const custom = { ...parameters, userPrompt: '有悬念，不要叫卖', systemPrompt: '自然口语' };
  const value = buildPromptParameters({ taskType: 'storyboard', parameters: custom }, custom);
  assert.deepEqual(value.creativeInstructions, { user: '有悬念，不要叫卖', system: '自然口语' });
});
