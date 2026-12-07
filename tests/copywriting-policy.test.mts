import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copywritingIssues, recordCopywritingReview, transferCopywritingReview, expressionPlanFields,
  readExpressionPlan, copywritingScriptPolicy, copywritingAuditPolicy } from '../apps/server/src/infrastructure/copywriting-policy.ts';
import { creativeAuditDimensions, contentAuditDimensions } from '../apps/server/src/infrastructure/fission-audit-contract.ts';
import { creativeConceptContract, originalScriptContract } from '../apps/server/src/infrastructure/creative-output-contracts.ts';
import { selectCreativeConcept } from '../apps/server/src/infrastructure/creative-screening.ts';
import { validateOutput } from '../apps/server/src/infrastructure/structured-output.ts';
import { originalPrompt, validateOriginalPlan, type OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import { referenceCreativeSnapshot } from '../apps/server/src/modules/reference-analysis-rollout.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import { defaultRecreationOptions } from '../apps/server/src/infrastructure/recreation-options.ts';
import { buildReferenceExpressionEvidence, selectReferenceAdaptation } from '../apps/server/src/infrastructure/reference-expression-blueprint.ts';

const brief = { name: '杯子', facts: ['500ml'], appearance: '与参考图一致', imageAssetIds: [], prohibitedClaims: '' };
const method = { hookPattern: '观察', pacing: '自然', demonstration: '细节', conversion: '展示', reusableTechniques: ['特写'], avoidCopying: ['身份'] };
const input: AiGenerateInput = { workspaceId: 'fixture', taskId: 'fixture', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {},
  parameters: { productBrief: brief, creativeMethod: method, durationSeconds: 5, creativePolicyVersion: 1, directorPlanVersion: 1,
    structuredOutputVersion: 1, generationContractVersion: 1, evidenceReferenceVersion: 1, copywritingPolicyVersion: 1 } };
const expressionPlan = Object.fromEntries(expressionPlanFields.map(key => [key, '基于杯身画面的具体观察'])) as any;
const concepts = [0, 1, 2].map(i => ({ angle: '观察角度' + i, hook: '开场' + i, demonstration: '杯口到杯身', payoff: '全貌', factIds: [1],
  expressionPlan: { ...expressionPlan, variantDifference: '差异' + i }, scores: { hook: 4, evidence: 4, naturalness: 4, feasibility: 4, distinctness: 4 } }));
const success = (structured: unknown) => ({ status: 'succeeded' as const, outputReferences: { structured } });
const fixture = (generate: AiProvider['generate']): AiProvider => ({ name: 'fixture', capabilities: { taskTypes: ['storyboard', 'creative-screening'] }, generate });
function project(value: any, schema: any): any {
  if (schema.anyOf && value === undefined) return null;
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties).map(([key, child]) => [key, project(value[key], child)]));
  if (schema.type === 'array') return value.map((item: any) => project(item, schema.items));
  return value;
}
function draft(voiceover = '越看越喜欢') {
  const example = JSON.parse(originalPrompt('storyboard', input.parameters).userPrompt).requiredOutput;
  const normalized = validateOriginalPlan(example, brief);
  example.creativeBible = normalized.creativeBible; example.storyTimeline = normalized.storyTimeline;
  example.shots[0].shotPlan.voiceover = voiceover;
  return project(example, originalScriptContract({ factCount: 1, director: true, reference: false, batch: false, repair: false }).schema);
}
function review(plan: OriginalPlan, failed: readonly string[] = []) {
  return Object.fromEntries(creativeAuditDimensions.map(key => [key, { passed: !failed.includes(key),
    reason: '第1镜头口播重复泛泛赞美；改为有画面依据的具体观察，不添加功效或使用经历', evidence: [plan.shots[0].voiceover] }]));
}

test('expression planning is versioned, bounded and preserved by selection without changing legacy contracts', () => {
  const value = { concepts };
  assert.deepEqual(validateOutput(value, creativeConceptContract(1, false, true)), []);
  assert.equal(selectCreativeConcept(value, 1).selected.expressionPlan?.variantDifference, '差异0');
  const missing = { concepts: concepts.map(({ expressionPlan, ...rest }) => rest) };
  assert.ok(validateOutput(missing, creativeConceptContract(1, false, true)).length);
  assert.deepEqual(validateOutput(missing, creativeConceptContract(1, false)), []);
  assert.equal(creativeConceptContract(1, false).name, 'creative_concepts_v1');
  assert.equal(readExpressionPlan({ ...expressionPlan, viewpoint: 'a'.repeat(601) }), undefined);
  assert.equal(selectCreativeConcept(missing, 1).selected.expressionPlan, undefined);
});

test('review evidence is executable, server-owned and invalidated by edits or serialization', () => {
  const plan = validateOriginalPlan(draft(), brief);
  (plan as any).copyReview = review(plan, ['spokenNaturalness']);
  plan.claimWarnings = ['旧建议'];
  assert.deepEqual(copywritingIssues(plan), []);
  recordCopywritingReview(plan, review(plan, ['spokenNaturalness']));
  assert.equal(copywritingIssues(plan).length, 1);
  const validated = validateOriginalPlan(plan, brief);
  transferCopywritingReview(plan, validated);
  assert.equal(copywritingIssues(validated).length, 1);
  assert.deepEqual(copywritingIssues(structuredClone(plan)), []);
  validated.shots[0].voiceover = '改稿';
  assert.deepEqual(copywritingIssues(validated), []);
  const ungrounded = review(plan, ['spokenNaturalness']);
  ungrounded.spokenNaturalness.evidence = ['旧建议'];
  const fresh = validateOriginalPlan(draft(), brief);
  recordCopywritingReview(fresh, ungrounded);
  assert.deepEqual(copywritingIssues(fresh), []);
});

test('efficient creation returns factual-pass copywriting advice without automatic whole-script rewrites', async () => {
  let scripts = 0, audits = 0;
  const provider = fixture(async request => {
    if (request.taskType === 'creative-screening') return success({ concepts });
    scripts++;
    const data = JSON.parse(String(request.parameters.userPrompt));
    assert.equal(typeof data.requiredOutput, 'string');
    return success(draft());
  });
  const result = await generateOriginalPlans(provider, { ...input, parameters: { ...input.parameters, creativeEfficiencyVersion: 1 } }, 1, [], undefined, undefined, async value => {
    audits++;
    const plan = value as OriginalPlan;
    recordCopywritingReview(plan, review(plan, ['spokenNaturalness']));
    plan.claimWarnings = ['创意建议：口播可以更自然'];
    return plan;
  });
  assert.equal(result.status, 'succeeded'); assert.equal(scripts, 1); assert.equal(audits, 1);
  assert.ok((result.outputReferences!.structured as OriginalPlan).claimWarnings?.some(warning => warning.includes('更自然')));
  assert.ok((result.metadata?.creativeWarnings as string[]).some(warning => warning.includes('未为主观润色追加整稿生成')));
  assert.ok(!(result.metadata?.creativeWarnings as string[]).some(warning => warning.includes('次数上限')));
});

test('copywriting advice rewrites within the existing three-script budget, reaudits and retains the best draft', async () => {
  let ideas = 0, scripts = 0, audits = 0;
  const requests: AiGenerateInput[] = [];
  const creator = fixture(async request => {
    requests.push(request);
    if (request.taskType === 'creative-screening') { ideas++; return success({ concepts }); }
    scripts++;
    const data = JSON.parse(String(request.parameters.userPrompt));
    assert.ok(String(request.parameters.systemPrompt).includes(copywritingScriptPolicy));
    assert.ok(data.selectedConcept.expressionPlan);
    assert.equal(data.spokenScript, undefined);
    if (scripts > 1) {
      assert.match(data.validationFeedback, /原文：/);
      assert.match(data.validationFeedback, /不沿用旧审核结论/);
    }
    return success(draft(['越看越喜欢', '先看杯口，再看杯身', '好看又好用'][scripts - 1]));
  });
  const auditor = fixture(async request => {
    audits++;
    assert.ok(String(request.parameters.systemPrompt).includes(copywritingAuditPolicy));
    const data = JSON.parse(String(request.parameters.userPrompt));
    const entry = data.evidenceCatalog.entries.find((item: any) => item.field === 'voiceover');
    assert.ok(entry);
    const answer = { approved: true, issues: [], warnings: [],
      creativeReview: Object.fromEntries(creativeAuditDimensions.map((key, i) => [key, { passed: i >= (audits === 2 ? 1 : 2),
        reason: '第1镜头表达空泛；保留场景，改为基于画面的具体观察', evidence: [entry.id] }])),
      contentReview: Object.fromEntries(contentAuditDimensions.map(key => [key, true])),
      requiredBenefitReview: null, referenceAdaptationReview: null, visualAdjustments: null };
    const contract = request.parameters.outputContract as any;
    const output = Object.fromEntries(Object.keys(contract.schema.properties).map(key => [key, answer[key]]));
    assert.deepEqual(validateOutput(output, contract), []);
    return success(output);
  });
  const evidence = fissionImageEvidence([{ bytes: Buffer.from('fixture'), mimeType: 'image/jpeg' }]);
  const result = await generateOriginalPlans(creator, input, 1, [], undefined, undefined, async value => {
    const audited = await auditFissionFacts(auditor, input, brief, value as OriginalPlan, [], evidence, {
      creativeReview: true, structuredOutputVersion: 1, evidenceReferenceVersion: 1, copywritingPolicyVersion: 1 });
    const checked = validateOriginalPlan(audited, brief);
    transferCopywritingReview(audited, checked);
    return checked;
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(ideas, 1); assert.equal(scripts, 3); assert.equal(audits, 3);
  const output = result.outputReferences!.structured as OriginalPlan;
  assert.equal(output.shots[0].voiceover, '先看杯口，再看杯身');
  assert.ok(output.claimWarnings?.some(item => item.includes('具体观察')));
  assert.ok((result.metadata?.creativeWarnings as string[]).some(item => item.includes('文案优化')));
});

for (const code of ['CREATIVE_REQUEST_BUDGET_EXHAUSTED', 'FISSION_AUDIT_RECOVERY_EXHAUSTED', 'FISSION_AUDIT_FORMAT_INVALID']) {
  test(`optimization exhaustion ${code} retains an already audited draft without another budget`, async () => {
    let scripts = 0, audits = 0;
    const creator = fixture(async request => {
      if (request.taskType === 'creative-screening') return success({ concepts });
      scripts++;
      if (scripts > 1 && code === 'CREATIVE_REQUEST_BUDGET_EXHAUSTED') throw Object.assign(new Error('budget'), { code });
      return success(draft());
    });
    const result = await generateOriginalPlans(creator, input, 1, [], undefined, undefined, async value => {
      audits++;
      if (audits > 1) throw Object.assign(new Error('budget'), { code });
      const plan = value as OriginalPlan;
      recordCopywritingReview(plan, review(plan, ['spokenNaturalness']));
      return plan;
    });
    assert.equal(result.status, 'succeeded'); assert.equal(scripts, 2);
    assert.equal((result.outputReferences!.structured as OriginalPlan).shots[0].voiceover, '越看越喜欢');
  });
}

test('unknown execution is never hidden by best-draft fallback', async () => {
  let scripts = 0;
  await assert.rejects(generateOriginalPlans(fixture(async request => {
    if (request.taskType === 'creative-screening') return success({ concepts });
    if (scripts++) throw Object.assign(new Error('unknown'), { code: 'CREATIVE_EXECUTION_UNKNOWN' });
    return success(draft());
  }), input, 1, [], undefined, undefined, async value => {
    recordCopywritingReview(value as OriginalPlan, review(value as OriginalPlan, ['spokenNaturalness']));
    return value as OriginalPlan;
  }), { code: 'CREATIVE_EXECUTION_UNKNOWN' });
});

for (const code of ['FISSION_FACT_CHECK_UNAVAILABLE', 'GENERATION_EXECUTION_REPLACED']) {
  test(`a later ${code} is not disguised as copywriting success`, async () => {
    let audits = 0;
    await assert.rejects(generateOriginalPlans(fixture(async request => success(request.taskType === 'creative-screening' ? { concepts } : draft())),
      input, 1, [], undefined, undefined, async value => {
        if (audits++) throw Object.assign(new Error(code), { code });
        recordCopywritingReview(value as OriginalPlan, review(value as OriginalPlan, ['spokenNaturalness']));
        return value as OriginalPlan;
      }), { code });
    assert.equal(audits, 2);
  });
}

test('a factually rejected rewrite is never delivered instead of the earlier audited draft', async () => {
  let scripts = 0, audits = 0;
  const result = await generateOriginalPlans(fixture(async request => {
    if (request.taskType === 'creative-screening') return success({ concepts });
    return success(draft(scripts++ ? '保证永远不漏' : '看杯口这一圈'));
  }), input, 1, [], undefined, undefined, async value => {
    if (audits++) throw Object.assign(new Error('未经确认的保证'), { code: 'FISSION_FACT_CHECK_FAILED' });
    recordCopywritingReview(value as OriginalPlan, review(value as OriginalPlan, ['spokenNaturalness']));
    return value as OriginalPlan;
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(audits, 3);
  assert.equal((result.outputReferences!.structured as OriginalPlan).shots[0].voiceover, '看杯口这一圈');
});

test('confirmed versions remain untouched and policy-disabled tasks do not get new writing instructions', async () => {
  const existing = validateOriginalPlan(draft(), brief);
  const result = await generateOriginalPlans(fixture(async () => assert.fail('confirmed script must not dispatch')), input, 1, [existing]);
  assert.equal(result.outputReferences!.structured, existing);
  let calls = 0;
  await generateOriginalPlans(fixture(async request => {
    calls++;
    assert.ok(!String(request.parameters.systemPrompt).includes(copywritingScriptPolicy));
    return success(draft());
  }), { ...input, parameters: { ...input.parameters, copywritingPolicyVersion: undefined } }, 1, [], undefined, undefined, undefined, draft());
  assert.equal(calls, 0, 'pending valid draft is reused without concept or script calls');
  await generateOriginalPlans(fixture(async request => {
    calls++;
    assert.ok(!String(request.parameters.systemPrompt).includes(copywritingScriptPolicy));
    return success(draft());
  }), { ...input, parameters: { ...input.parameters, creativePolicyVersion: undefined, copywritingPolicyVersion: undefined } }, 1);
  assert.equal(calls, 1);
});

test('unsupported copywriting snapshots reject before dispatch', async () => {
  for (const parameters of [{ ...input.parameters, copywritingPolicyVersion: 2 }, { ...input.parameters, evidenceReferenceVersion: undefined }]) {
    await assert.rejects(generateOriginalPlans(fixture(async () => assert.fail('must not dispatch')), { ...input, parameters }, 1), { code: 'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED' });
  }
});

test('new task snapshot supports an independent copywriting rollback and dependency switches', () => {
  const keys = ['COPYWRITING_POLICY_ENABLED', 'REFERENCE_ADAPTATION_ENABLED', 'STRUCTURED_GENERATION_ENABLED', 'STRUCTURED_GENERATION_CONTRACTS_ENABLED', 'STRUCTURED_GENERATION_EVIDENCE_ENABLED'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    keys.forEach(key => delete process.env[key]);
    assert.equal(referenceCreativeSnapshot().copywritingPolicyVersion, 1);
    for (const key of keys) {
      process.env[key] = 'false';
      assert.equal(referenceCreativeSnapshot().copywritingPolicyVersion, undefined);
      delete process.env[key];
    }
  } finally {
    keys.forEach(key => { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; });
  }
});

test('reference concepts preserve per-variant expression plans with their attributed mappings', () => {
  const evidence = buildReferenceExpressionEvidence({ shotMatches: [{ visual: '先杯口后杯身' }], transcript: { text: '看清细节' } });
  const observation = evidence.observations[0];
  const value = { mechanisms: [{ id: 'm1', function: '观察', relationship: '局部到整体', interpretation: '看清结构', evidence: [{ observationId: observation.id, quote: observation.text }] }],
    concepts: concepts.map(({ scores, ...concept }) => ({ ...concept, whyItFitsProduct: '展示杯身', mappings: [{ mechanismId: 'm1', decision: 'replace', reason: '适配杯子', productFactIds: [1], expression: '看杯口' }] })),
    selectedIndex: 1, selectionReason: '适合当前商品' };
  assert.deepEqual(validateOutput(value, creativeConceptContract(1, true, true)), []);
  const result = selectReferenceAdaptation(value, evidence, 1);
  assert.equal(result.selected.expressionPlan?.variantDifference, '差异1');
  assert.equal(result.alternatives.length, 3);
});

for (const language of ['zh-CN', 'en-US', 'ja-JP'] as const) {
  test(`explicit user style and silent ${language} settings reach planning and writing unchanged`, async () => {
    let scripts = 0;
    const creativeInstructions = { user: '保留指定台词原文，克制展示，不要催单', system: '' };
    const options = { ...defaultRecreationOptions({ durationSeconds: 5, size: '720x1280' }), language, voiceover: false };
    const result = await generateOriginalPlans(fixture(async request => {
      const data = JSON.parse(String(request.parameters.userPrompt));
      assert.deepEqual(data.creativeInstructions, creativeInstructions);
      if (request.taskType === 'creative-screening') {
        assert.deepEqual(data.recreationOptions, options);
        return success({ concepts });
      }
      scripts++;
      assert.equal(data.deliverySettings.language, language);
      assert.equal(data.deliverySettings.voiceover, false);
      assert.match(data.copywritingInstruction, /不可擅改用户锁定台词/);
      assert.match(data.copywritingInstruction, /不添加旁白/);
      return success(draft(language === 'en-US' ? 'Look at the rim.' : language === 'ja-JP' ? 'ふちを見て。' : '看杯口这一圈。'));
    }), { ...input, parameters: { ...input.parameters, creativeInstructions, recreationOptions: options } }, 1);
    assert.equal(result.status, 'succeeded'); assert.equal(scripts, 1);
  });
}
