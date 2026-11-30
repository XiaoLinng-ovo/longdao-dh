import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { marketingClaimPolicy } from '../apps/server/src/infrastructure/marketing-claims.ts';

const evidence = fissionImageEvidence([{ bytes: Buffer.from('test image'), mimeType: 'image/jpeg' }]);
const input = {taskId:'t',workspaceId:'w',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{}};
const brief = {name:'条纹毛衣',appearance:'条纹撞色圆领',facts:['绵羊毛'],imageAssetIds:[],prohibitedClaims:''};
const plan = {shots:[{visual:'固定镜头',videoPrompt:'粉色与深棕色条纹，在窗前展示',voiceover:'绵羊毛'}]} as OriginalPlan;
const ok = {approved:true,issues:[]};
const provider = (responses: unknown[], received: AiGenerateInput[] = []): AiProvider => ({
  name:'fixture',capabilities:{taskTypes:['storyboard']},async generate(request){
    received.push(request);
    return {status:'succeeded',outputReferences:{structured:responses.shift()}};
  },
});

test('creative audit requires per-dimension conclusions grounded in actual script quotes',async()=>{
  const dimensions=['hook','benefitConnection','demonstration','spokenNaturalness','rhythm','platformFit','distinctness'];
  const creativeReview=Object.fromEntries(dimensions.map(key=>[key,{passed:true,reason:'结合实际展示和口语',evidence:['绵羊毛']}]));
  const requests:AiGenerateInput[]=[];let report:unknown;
  const approved=await auditFissionFacts(provider([{...ok,creativeReview}],requests),input,brief,plan,[],evidence,
    {creativeReview:true,previousPlans:[plan],onReview:async value=>{report=value;}});
  assert.equal(approved.shots[0].voiceover,'绵羊毛');assert.ok(report);
  assert.equal(JSON.parse(String(requests[0].parameters.userPrompt)).previousPlans.length,1);
  for(const bad of [undefined,{...creativeReview,hook:{passed:true,reason:'合格',evidence:['不存在的原句']}}]) {
    await assert.rejects(()=>auditFissionFacts(provider([{...ok,creativeReview:bad}]),input,brief,plan,[],evidence,{creativeReview:true}),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
  }
  await assert.rejects(()=>auditFissionFacts(provider([{...ok,creativeReview:{...creativeReview,spokenNaturalness:{passed:false,reason:'口语机械需具体改写',evidence:['绵羊毛']}}}]),
    input,brief,plan,[],evidence,{creativeReview:true}),{code:'FISSION_FACT_CHECK_FAILED'});
});

test('low impact uncertain visual phrasing is changed locally and must pass another image-based audit', async () => {
  const requests: AiGenerateInput[] = [];
  const adjustment={approved:false,issues:[],visualAdjustments:[{shotIndex:1,field:'videoPrompt',phrase:'粉色与深棕色条纹'}]};
  const audited=await auditFissionFacts(provider([adjustment,ok],requests),input,brief,plan,[],evidence,{allowVisualAdjustment:true});
  assert.equal(audited.shots[0].videoPrompt,'商品外观与参考图保持一致，在窗前展示');
  assert.equal(audited.shots[0].voiceover,plan.shots[0].voiceover);
  assert.equal(plan.shots[0].videoPrompt,'粉色与深棕色条纹，在窗前展示');
  assert.equal(requests.length,2);
  assert.ok(requests.every(request=>request.parameters.visualFrames===evidence.visualFrames));
  await assert.rejects(() => auditFissionFacts(provider([adjustment,{approved:false,issues:['材质未经确认']}]),input,brief,plan,[],evidence,{allowVisualAdjustment:true}),{code:'FISSION_FACT_CHECK_FAILED'});
});

test('claims are blocked and audit cannot silently revise voiceover or manual edits', async () => {
  await assert.rejects(() => auditFissionFacts(provider([{approved:false,issues:['未经确认的价格'],visualAdjustments:[]}]),input,brief,plan,[],evidence,{allowVisualAdjustment:true}),{code:'FISSION_FACT_CHECK_FAILED'});
  for (const field of ['voiceover','videoPrompt']) {
    const outputs=[{approved:false,issues:[],visualAdjustments:[{shotIndex:1,field,phrase:field==='voiceover'?'绵羊毛':'粉色与深棕色条纹'}]},ok];
    await assert.rejects(() => auditFissionFacts(provider(outputs),input,brief,plan,[],evidence,{allowVisualAdjustment:field==='voiceover'}),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
    assert.equal(outputs.length,1);
  }
});

test('missing evidence and an image-incompatible provider never become fact rejections', async () => {
  assert.throws(() => fissionImageEvidence([]),{code:'FISSION_AUDIT_IMAGE_MISSING'});
  const noVision=provider([]);
  noVision.generate=async()=>({status:'failed',metadata:{httpStatus:400,errorMessage:'Model does not support image inputs'}});
  await assert.rejects(() => auditFissionFacts(noVision,input,brief,plan,[],evidence),{code:'FISSION_AUDIT_MODEL_NO_VISION'});
  await assert.rejects(() => auditFissionFacts(provider([{}]),input,brief,plan,[],evidence),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
});

test('generation and audit share graded claims policy and accept product-name evidence', async () => {
  const method={hookPattern:'问题',pacing:'快',demonstration:'细节',conversion:'展示',reusableTechniques:['特写'],avoidCopying:['身份']};
  const namedBrief={...brief,name:'李宁男款保暖针织运动服'};
  const prompt=originalPrompt('storyboard',{productBrief:namedBrief,creativeMethod:method,durationSeconds:5});
  assert.ok(prompt.systemPrompt.includes(marketingClaimPolicy));
  assert.ok(!prompt.systemPrompt.includes('所有商品主张只能来自编号事实'));
  const received:AiGenerateInput[]=[];
  await auditFissionFacts(provider([ok],received),input,namedBrief,plan,[],evidence);
  const audit=received[0].parameters;
  assert.ok(String(audit.systemPrompt).includes(marketingClaimPolicy));
  assert.match(String(audit.systemPrompt),/不能因为商品名称未逐条收入facts/);
  assert.equal(JSON.parse(String(audit.userPrompt)).productName,namedBrief.name);
  assert.match(marketingClaimPolicy,/用户明确填写的禁止表述始终有效/);
});

test('subjective praise passes unchanged, general unverified benefits become nonblocking deduplicated reminders', async () => {
  const subjective={...plan,shots:[{...plan.shots[0],voiceover:'太好看了，穿搭直接拿捏'}]};
  const passed=await auditFissionFacts(provider([ok]),input,brief,subjective,[],evidence);
  assert.equal(passed.claimWarnings,undefined);
  assert.deepEqual(passed,subjective);
  const ordinary={...plan,shots:[{...plan.shots[0],voiceover:'保暖又透气，穿着显瘦'}]};
  const warning='第1镜头口播“保暖又透气”缺少已确认资料，可补充商品说明核实';
  const responses=[{...ok,warnings:[warning,' '+warning+' ']}];
  const audited=await auditFissionFacts(provider(responses),input,brief,ordinary,[],evidence);
  assert.deepEqual(audited.claimWarnings,[warning]);
  assert.deepEqual(audited.shots,ordinary.shots,'never rewrite voiceover or subtitle');
  assert.equal(ordinary.claimWarnings,undefined,'input remains unmodified');
  assert.equal(responses.length,0,'warning needs no retry or regeneration');
  const rechecked=await auditFissionFacts(provider([ok]),input,brief,audited,[],evidence);
  assert.equal(rechecked.claimWarnings,undefined,'fresh approval removes stale or client-provided warnings');
});

test('objective, transactional and guaranteed claims remain blocking even with ordinary-benefit reminders', async () => {
  for(const claim of ['100%羊毛','仅售9.9元，库存只剩十件','官方认证','保证瘦十斤','绝对不起球','永久保温','百分百防水']) {
    const candidate={...plan,shots:[{...plan.shots[0],voiceover:claim}]};
    await assert.rejects(()=>auditFissionFacts(provider([{approved:false,issues:['第1镜头口播“'+claim+'”缺少依据或包含效果保证'],warnings:['保暖待核实']}]),input,brief,candidate,[],evidence),{code:'FISSION_FACT_CHECK_FAILED'});
    assert.equal(candidate.shots[0].voiceover,claim);
    assert.ok(marketingClaimPolicy.includes(claim)||['100%羊毛','仅售9.9元，库存只剩十件','官方认证'].includes(claim));
  }
});

test('malformed warning output and inconsistent approval fail closed', async () => {
  for(const warnings of [null,'保暖',{},[''],[12],['字'.repeat(401)],Array(11).fill('待核实')]) {
    await assert.rejects(()=>auditFissionFacts(provider([{...ok,warnings}]),input,brief,plan,[],evidence),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
  }
  for(const output of [{approved:false,issues:[],warnings:['保暖待核实']},{approved:true,issues:['虚构价格'],warnings:[]}]) {
    await assert.rejects(()=>auditFissionFacts(provider([output]),input,brief,plan,[],evidence),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
  }
});

test('warnings survive plan validation and visual adjustment re-audit without becoming evidence', async () => {
  const warning='第1镜头口播“保暖”待商品说明核实';
  const full={title:'穿搭',creativeConcept:'展示',adaptationNotes:'新创作',shots:[{index:1,durationSeconds:5,visual:'展示衣服',videoPrompt:'展示商品',voiceover:'保暖又好看',sellingPoint:'绵羊毛',factIds:[1]}],claimWarnings:[warning]};
  assert.deepEqual(validateOriginalPlan(full,brief).claimWarnings,[warning]);
  assert.throws(()=>validateOriginalPlan({...full,claimWarnings:[null]},brief),{code:'ORIGINAL_PLAN_INVALID'});
  const adjustment={approved:false,issues:[],visualAdjustments:[{shotIndex:1,field:'videoPrompt',phrase:'粉色与深棕色条纹'}]};
  const reviewed=await auditFissionFacts(provider([adjustment,{...ok,warnings:[warning]}]),input,brief,plan,[],evidence,{allowVisualAdjustment:true});
  assert.deepEqual(reviewed.claimWarnings,[warning]);
  assert.equal(reviewed.shots[0].voiceover,plan.shots[0].voiceover);
});
