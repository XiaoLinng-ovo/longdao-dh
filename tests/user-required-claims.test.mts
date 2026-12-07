import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import type { AiGenerateInput } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { userRequiredClaimsPolicy } from '../apps/server/src/infrastructure/user-required-claims.ts';
import { adaptationDimensions } from '../apps/server/src/infrastructure/reference-adaptation-plan.ts';

const evidence = fissionImageEvidence([{ bytes: Buffer.from('fixture'), mimeType: 'image/jpeg' }]);
const input = { taskId: 'fixture', workspaceId: 'fixture', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {} };
const brief = { name: '一次性袜子', appearance: '如参考图', facts: ['画面主体与参考图一致'], imageAssetIds: [], prohibitedClaims: '不得虚构价格、认证或销售数据' };
const plan = { title: '古风展示', shots: [{ durationSeconds: 5, visual: '古风木案前展示袜子', videoPrompt: '古风木案前展示袜子', voiceover: 'EO独立包装免洗，7A抑味，细织网眼透气，C跟不掉磨', subtitle: '', sellingPoint: '用户填写的卖点', factIds: [] }] } as unknown as OriginalPlan;

test('recreation user requirements are available to audit as requirements, not verified facts', async () => {
  const requests: AiGenerateInput[] = [];
  const provider = { generate: async (request: AiGenerateInput) => { requests.push(request); return { status: 'succeeded' as const, outputReferences: { structured: { approved: true, repairAction: 'none', issues: [], warnings: [], requiredBenefitReview: [] } } }; } };
  const result = await auditFissionFacts(provider as any, input, brief, plan, ['EO灭菌、独立包装、免洗日抛', '7A抗菌抑味'], evidence, { structuredOutputVersion: 1, creativeEfficiencyVersion: 1, allowUserRequiredClaims: true });
  assert.deepEqual(result.shots, plan.shots);
  assert.ok(result.claimWarnings?.some(w => w.includes('第1项') && w.includes('未独立核验')));
  assert.ok(result.claimWarnings?.some(w => w.includes('第2项') && w.includes('未独立核验')));
  const payload = JSON.parse(String(requests[0].parameters.userPrompt));
  assert.equal(payload.generationRequirements.source, 'user-recreation-brief');
  assert.ok(String(requests[0].parameters.systemPrompt).endsWith(userRequiredClaimsPolicy));
  assert.equal(payload.generationRequirements.usage, 'creative-draft-only');
  assert.equal(payload.generationRequirements.verifiedProductFacts, false);
  assert.equal((plan as OriginalPlan).claimWarnings, undefined);
});

test('user requirement mode does not weaken prohibited claims', async () => {
  let calls = 0;
  const provider = { generate: async () => { calls++; return { status: 'succeeded' as const, outputReferences: { structured: { approved: false, issues: ['不得虚构价格'], warnings: [], repairAction: 'needs-input', requiredBenefitReview: null } } }; } };
  await assert.rejects(() => auditFissionFacts(provider as any, input, brief, plan, ['仅售9.9元'], evidence, { structuredOutputVersion: 1, evidenceReferenceVersion: 1, creativeEfficiencyVersion: 1, allowUserRequiredClaims: true }), { code: 'FISSION_PRODUCT_EVIDENCE_REQUIRED' });
  assert.equal(calls, 1);
});

test('real script builder preserves declaration policy and original requirements without changing verified facts', async () => {
  const parameters = { renderMode: 'ai-original', recreationSessionId: 'fixture-session', productBrief: brief,
    creativeMethod: { hookPattern: '互动', pacing: '自然', demonstration: '展开袜子', conversion: '了解', reusableTechniques: ['细节'], avoidCopying: ['身份'] },
    durationSeconds: 5, videoGenerationModel: 'seedance-2.0', creativeEfficiencyVersion: 1, structuredOutputVersion: 1, evidenceReferenceVersion: 1,
    requiredFacts: ['独立包装免洗日抛', '网眼透气、C字后跟'] };
  let calls = 0;
  const provider = { generate: async (request: AiGenerateInput) => {
    calls++;
    const data = JSON.parse(String(request.parameters.userPrompt));
    assert.ok(String(request.parameters.systemPrompt).endsWith(userRequiredClaimsPolicy));
    assert.deepEqual(data.requiredFacts, parameters.requiredFacts);
    assert.equal(data.generationRequirements.source, 'user-recreation-brief');
    assert.equal(data.generationRequirements.verifiedProductFacts, false);
    assert.deepEqual(data.product.facts.map((f: any) => f.fact), brief.facts);
    const draft = JSON.parse(originalPrompt('storyboard', parameters).userPrompt).requiredOutput;
    delete draft.adaptation;
    return { status: 'succeeded' as const, outputReferences: { structured: draft } };
  } };
  const result = await generateOriginalPlans(provider as any, { ...input, parameters }, 1);
  assert.equal(result.status, 'succeeded');
  assert.equal(calls, 1);
});

test('catalog scripts without a recreation session retain the original evidence rules', async () => {
  let request: AiGenerateInput | undefined;
  const provider = { generate: async (value: AiGenerateInput) => { request = value; return { status: 'succeeded' as const,
    outputReferences: { structured: { approved: true, issues: [], warnings: [] } } }; } };
  await auditFissionFacts(provider as any, input, brief, plan, [], evidence);
  assert.ok(!String(request!.parameters.systemPrompt).includes(userRequiredClaimsPolicy));
  assert.equal(JSON.parse(String(request!.parameters.userPrompt)).generationRequirements.source, 'user-generation-request');
});

test('five-second draft keeps missing coverage visible without inventing verification or changing duration', async () => {
  const shortPlan = { ...plan, shots: [{ ...plan.shots[0], voiceover: '独立包装，开袋就穿' }] };
  const provider = { generate: async () => ({ status: 'succeeded' as const, outputReferences: { structured: {
    approved: true, repairAction: 'none', issues: [], warnings: [], requiredBenefitReview: [
      { requirementIndex: 1, coverage: 'explicit', highlighted: true, reason: '口播已表达', evidence: [{ shotIndex: 1, field: 'voiceover', quote: '独立包装，开袋就穿' }] },
      { requirementIndex: 2, coverage: 'missing', highlighted: false, reason: '5秒内优先展示开袋即穿，网眼透气和后跟利益未覆盖，仍需确认取舍', evidence: [] },
    ],
  } } }) };
  const result = await auditFissionFacts(provider as any, input, brief, shortPlan,
    ['独立包装开袋即穿', '网眼透气、C字后跟不掉跟'], evidence,
    { structuredOutputVersion: 1, creativeEfficiencyVersion: 1, allowUserRequiredClaims: true });
  assert.equal(result.shots[0].durationSeconds, 5);
  assert.deepEqual(result.shots, shortPlan.shots);
  assert.ok(result.claimWarnings?.some(w => w.startsWith('卖点强化建议：') && w.includes('未覆盖')));
  assert.ok(result.claimWarnings?.some(w => w.includes('未独立核验')));
});

test('reference concept, five-second script and real audit share user provenance without extra regeneration', async () => {
  const requiredFacts = ['独立包装开袋即穿', '网眼透气'];
  const visual = '古风木窗前，两位古装人物递出独立包装袜子，再开袋展开';
  const parameters = { renderMode: 'ai-original', recreationSessionId: 'fixture-session', productBrief: brief,
    referenceAdaptationVersion: 1, creativePolicyVersion: 1, structuredOutputVersion: 1, evidenceReferenceVersion: 1,
    creativeEfficiencyVersion: 1, durationSeconds: 5, videoGenerationModel: 'seedance-2.0', requiredFacts,
    creativeMethod: { hookPattern: '递出悬念', pacing: '自然', demonstration: '展开袜子', conversion: '了解', reusableTechniques: ['递出揭示'], avoidCopying: ['人物身份'] },
    sourceEvidence: { durationSeconds: 30, shotMatches: [{ sourceStartSeconds: 0, sourceEndSeconds: 30, visual: '古装人物先递出物品，再展开揭示' }],
      referenceUnderstanding: { scene: '木窗古装室内', person: '两位古装人物', mood: '轻喜剧' } } };
  const requests: AiGenerateInput[] = [];
  const provider = { generate: async (request: AiGenerateInput) => {
    requests.push(request);
    assert.ok(String(request.parameters.systemPrompt).endsWith(userRequiredClaimsPolicy));
    const data = JSON.parse(String(request.parameters.userPrompt));
    assert.equal(data.generationRequirements.source, 'user-recreation-brief');
    assert.equal(data.generationRequirements.verifiedProductFacts, false);
    if (request.parameters.visualFrames) {
      return { status: 'succeeded' as const, outputReferences: { structured: {
        approved: true, repairAction: 'none', issues: [], warnings: [],
        referenceAdaptationReview: Object.fromEntries(adaptationDimensions.map(d => [d, { passed: true, reason: '古装递出揭示关系已落实', evidence: [visual] }])),
        requiredBenefitReview: [
          { requirementIndex: 1, coverage: 'explicit', highlighted: true, reason: '口播已落实', evidence: [{ shotIndex: 1, field: 'voiceover', quote: '独立包装，开袋就穿' }] },
          { requirementIndex: 2, coverage: 'missing', highlighted: false, reason: '5秒优先保留开袋即穿，透气利益未覆盖', evidence: [] },
        ],
      } } };
    }
    assert.deepEqual(data.requiredFacts, requiredFacts);
    if (request.taskType === 'creative-screening') {
      return { status: 'succeeded' as const, outputReferences: { structured: {
        mechanisms: [{ id: 'm1', function: '递出揭示', relationship: '先递物后展开', interpretation: '悬念关系，不保证效果', evidence: [{ observationId: 'shot-1', quote: '古装人物先递出物品，再展开揭示' }] }],
        concepts: ['递出悬念', '开袋对照', '近景揭示'].map(angle => ({ angle, hook: '先递出包装', demonstration: '开袋展开袜子', payoff: '开袋即穿', factIds: [1], whyItFitsProduct: '展示参考图袜子',
          mappings: [{ mechanismId: 'm1', decision: 'replace', reason: '递物关系替换为展示袜子', productFactIds: [1], expression: '古装递出后开袋' }] })), selectedIndex: 0, selectionReason: '适合5秒呈现',
      } } };
    }
    const draft = JSON.parse(originalPrompt('storyboard', parameters).userPrompt).requiredOutput;
    delete draft.adaptation;
    draft.shots.forEach((shot: any) => { shot.voiceover = '独立包装，开袋就穿'; shot.visual = visual; });
    draft.timelineTrace = draft.storyTimeline.beats.map((beat: any) => ({ beatId: beat.id, mechanismIds: ['m1'], audienceChange: '认出独立包装袜子', audioVisualRelation: '递物展开与口播对应' }));
    return { status: 'succeeded' as const, outputReferences: { structured: draft } };
  } };
  const result = await generateOriginalPlans(provider as any, { ...input, parameters }, 1, [], undefined, undefined,
    candidate => auditFissionFacts(provider as any, input, brief, candidate as OriginalPlan, requiredFacts, evidence,
      { structuredOutputVersion: 1, creativeEfficiencyVersion: 1, allowUserRequiredClaims: true }));
  assert.equal(result.status, 'succeeded');
  assert.equal(requests.length, 3, 'one concept, one script, one audit; no advisory regeneration');
  const saved = result.outputReferences!.structured as OriginalPlan;
  assert.equal(saved.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0), 5);
  assert.ok(saved.referenceAdaptation?.review);
  assert.ok(saved.claimWarnings?.some(w => w.includes('透气利益未覆盖')));
  assert.ok(saved.claimWarnings?.some(w => w.includes('未独立核验')));
  assert.deepEqual(parameters.productBrief.facts, brief.facts);
});
