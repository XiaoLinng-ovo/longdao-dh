import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditFissionFacts, fissionImageEvidence, requiredFactsContext, requiredFactsInstruction } from '../apps/server/src/infrastructure/fission-facts.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { marketingClaimPolicy } from '../apps/server/src/infrastructure/marketing-claims.ts';
import { storyboardDeliveryReview, storyboardDeliveryPolicy } from '../apps/server/src/infrastructure/storyboard-delivery-review.ts';
import { defaultRecreationOptions } from '../apps/server/src/infrastructure/recreation-options.ts';

const evidence = fissionImageEvidence([{ bytes: Buffer.from('test image'), mimeType: 'image/jpeg' }]);
const input = {taskId:'t',workspaceId:'w',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{}};
const brief = {name:'条纹毛衣',appearance:'条纹撞色圆领',facts:['绵羊毛'],imageAssetIds:[],prohibitedClaims:''};
const plan = {shots:[{visual:'固定镜头',videoPrompt:'粉色与深棕色条纹，在窗前展示',voiceover:'绵羊毛'}]} as OriginalPlan;
const ok = {approved:true,issues:[]};

test('disabled effects are resolved for audit without changing the saved script or hiding factual claims', async () => {
  const settings = defaultRecreationOptions({durationSeconds:5,size:'720x1280'});
  const candidate = {...plan, musicSuggestion:'舒缓音乐', claimWarnings:['旧音效设置不一致'], shots:[{...plan.shots[0],
    soundEffect:'展开放下被角时轻微布料摩擦声', music:'轻音乐',
    shotPlan:{soundDesign:{music:'轻音乐',effects:['布料摩擦声']},voiceover:'绵羊毛'} as any}]};
  const before = structuredClone(candidate), requests: AiGenerateInput[] = [];
  const reviewed = await auditFissionFacts(provider([ok],requests),input,brief,candidate,[],evidence,{deliverySettings:settings});
  const payload = JSON.parse(String(requests[0].parameters.userPrompt));
  assert.equal(payload.deliverySettings.soundEffects,false,'confirmation-only audits must receive settings too');
  assert.equal(payload.deliveryExecution.soundEffectsEnabled,false);
  assert.equal(payload.plan.shots[0].soundEffect,'无');
  assert.deepEqual(payload.plan.shots[0].shotPlan.soundDesign,{music:'',effects:[]});
  assert.equal(payload.plan.musicSuggestion,'');
  assert.equal(payload.plan.claimWarnings,undefined,'historical review suggestions are not evidence for a fresh review');
  assert.equal(payload.plan.shots[0].voiceover,candidate.shots[0].voiceover);
  assert.equal(payload.plan.shots[0].visual,candidate.shots[0].visual);
  assert.ok(String(requests[0].parameters.systemPrompt).includes(storyboardDeliveryPolicy));
  assert.deepEqual(candidate,before);
  assert.deepEqual(reviewed.shots,candidate.shots);
  assert.equal(reviewed.claimWarnings,undefined,'fresh approval clears historical reminders');
});

test('enabled effects and legacy scripts retain their original audit content', () => {
  const candidate = {...plan,shots:[{...plan.shots[0],soundEffect:'摩擦声'}]};
  const settings = {...defaultRecreationOptions({durationSeconds:5,size:'720x1280'}),soundEffects:true};
  assert.deepEqual(storyboardDeliveryReview(candidate,settings).plan,candidate);
  assert.deepEqual(storyboardDeliveryReview(candidate).plan,candidate);
});

test('disabled voiceover does not erase unsupported claims from fact review', async () => {
  const settings = {...defaultRecreationOptions({durationSeconds:5,size:'720x1280'}),voiceover:false};
  const candidate = {...plan,shots:[{...plan.shots[0],voiceover:'保证瘦十斤',subtitle:'保证瘦十斤'}]};
  const requests: AiGenerateInput[] = [];
  await assert.rejects(auditFissionFacts(provider([{approved:false,issues:['无依据的效果保证']}],requests),input,brief,candidate,[],evidence,{deliverySettings:settings}),{code:'FISSION_FACT_CHECK_FAILED'});
  const payload=JSON.parse(String(requests[0].parameters.userPrompt));
  assert.equal(payload.deliveryExecution.voiceoverEnabled,false);
  assert.equal(payload.plan.shots[0].subtitle,'保证瘦十斤');
  assert.equal(payload.plan.shots[0].voiceover,'保证瘦十斤');
});

test('storyboard generation receives execution settings before it writes audio suggestions', () => {
  const settings=defaultRecreationOptions({durationSeconds:5,size:'720x1280'});
  const method={hookPattern:'展示',pacing:'慢',demonstration:'细节',conversion:'展示',reusableTechniques:['特写'],avoidCopying:['身份']};
  const prompt=originalPrompt('storyboard',{productBrief:brief,creativeMethod:method,durationSeconds:5,recreationOptions:settings});
  const payload=JSON.parse(prompt.userPrompt);
  assert.equal(payload.videoGeneration.deliveryExecution.soundEffectsEnabled,false);
  assert.equal(payload.videoGeneration.deliveryExecution.policy,storyboardDeliveryPolicy);
});

test('raw user requirements are carried separately from verified facts in generation and audit', async () => {
  const method={hookPattern:'问题',pacing:'快',demonstration:'细节',conversion:'展示',reusableTechniques:['特写'],avoidCopying:['身份']};
  for (const required of [['防臭、舒适、透气、不掉跟'],['防臭','舒适','透气','不掉跟'],['穿着舒适，手部演示后展示上身'],['Comfortable / breathable'],['价格9.9元，容量500ml']]) {
    const original=structuredClone(brief);
    const prompt=originalPrompt('storyboard',{productBrief:brief,creativeMethod:method,durationSeconds:5,requiredFacts:required});
    const context=requiredFactsContext(required);
    const data=JSON.parse(prompt.userPrompt);
    assert.deepEqual(data.requiredFacts,required);
    assert.deepEqual(data.generationRequirements,context);
    assert.deepEqual(data.product.facts,brief.facts.map((fact,index)=>({id:index+1,fact})));
    const requests:AiGenerateInput[]=[];
    await auditFissionFacts(provider([ok],requests),input,brief,plan,required,evidence);
    const audit=JSON.parse(String(requests[0].parameters.userPrompt));
    assert.deepEqual(audit.generationRequirements,context);
    assert.deepEqual(audit.facts,brief.facts);
    assert.equal(context.verifiedProductFacts,false);
    assert.ok(String(requests[0].parameters.systemPrompt).includes(requiredFactsInstruction));
    assert.deepEqual(brief,original);
  }
});

test('required ordinary benefits remain reminders but missing, conflicting and unsupported objective requirements still reject', async () => {
  const required=['防臭、舒适、透气、不掉跟'];
  const warning='第1镜头口播“防臭”可补充商品说明核实';
  const reviewed=await auditFissionFacts(provider([{...ok,warnings:[warning]}]),input,brief,plan,required,evidence);
  assert.ok(reviewed.claimWarnings?.includes(warning));
  assert.ok(reviewed.claimWarnings?.some(text=>text.startsWith('卖点核对提示')));
  for (const issue of ['遗漏用户要求“不掉跟”','100%羊毛与已确认材质冲突','价格9.9元无已确认依据','违反用户禁止表述']) {
    await assert.rejects(()=>auditFissionFacts(provider([{approved:false,issues:[issue]}]),input,brief,plan,required,evidence),{code:'FISSION_FACT_CHECK_FAILED'});
  }
});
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
  const suggested = await auditFissionFacts(provider([{...ok,creativeReview:{...creativeReview,spokenNaturalness:{passed:false,reason:'口语机械需具体改写',evidence:['绵羊毛']}}}]),
    input,brief,plan,[],evidence,{creativeReview:true});
  assert.deepEqual(suggested.claimWarnings, ['创意建议：口语机械需具体改写']);
  assert.deepEqual(suggested.shots, plan.shots);
});

test('creative audit accepts decoded script quotes without another model request or rewriting', async () => {
  const dimensions=['hook','benefitConnection','demonstration','spokenNaturalness','rhythm','platformFit','distinctness'];
  for (const voiceover of ['床一铺好，卧室氛围就来了。\n这一整套，越看越喜欢。', '他说"这一套好看"', 'first\tsecond', 'C:\\clips\\new', 'first\r\nsecond']) {
    const candidate={...plan,shots:[{...plan.shots[0],voiceover}]};
    const before=structuredClone(candidate), requests:AiGenerateInput[]=[];
    const creativeReview=Object.fromEntries(dimensions.map(key=>[key,{passed:true,reason:'原文证据',evidence:[voiceover.replace(/\r\n/g,'\n')]}]));
    const reviewed=await auditFissionFacts(provider([{...ok,creativeReview}],requests),input,brief,candidate,[],evidence,{creativeReview:true});
    assert.deepEqual(reviewed,candidate);
    assert.deepEqual(candidate,before);
    assert.equal(requests.length,1);
  }
});

test('creative audit rejects malformed dimensions, metadata and cross-field evidence', async () => {
  const dimensions=['hook','benefitConnection','demonstration','spokenNaturalness','rhythm','platformFit','distinctness'];
  const creativeReview=Object.fromEntries(dimensions.map(key=>[key,{passed:true,reason:'原文证据',evidence:['绵羊毛']}]));
  const candidate={...plan,claimWarnings:['旧审核自述'],referenceAdaptation:{review:{reason:'审核自引'}}} as unknown as OriginalPlan;
  for(const bad of [undefined, {passed:'true',reason:'结论无效',evidence:['绵羊毛']}, {passed:true,reason:'',evidence:['绵羊毛']},
    ...[[], [''], ['不存在'], ['旧审核自述'], ['审核自引'], ['voiceover'], ['固定镜头粉色与深棕色条纹'], Array(6).fill('绵羊毛')].map(evidence=>({passed:true,reason:'证据无效',evidence}))]) {
    await assert.rejects(auditFissionFacts(provider([{...ok,creativeReview:{...creativeReview,hook:bad}}]),input,brief,candidate,[],evidence,{creativeReview:true}),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
  }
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

test('audit and appearance re-audit retain creative instructions without turning style into a hard gate', async () => {
  const requests: AiGenerateInput[] = [];
  const creativeInstructions = { system: '电影感棚拍', user: '固定机位，慢动作，不要快剪' };
  const adjustment = { approved: false, issues: [], visualAdjustments: [{ shotIndex: 1, field: 'videoPrompt', phrase: '粉色与深棕色条纹' }] };
  await auditFissionFacts(provider([adjustment, ok], requests), input, brief, plan, [], evidence, { allowVisualAdjustment: true, creativeInstructions });
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.deepEqual(JSON.parse(String(request.parameters.userPrompt)).creativeInstructions, creativeInstructions);
    assert.doesNotMatch(String(request.parameters.systemPrompt), /禁止慢动作|每2-3秒必须/);
    assert.match(String(request.parameters.systemPrompt), /不能因用户明确选择静态展示、固定机位、慢节奏/);
    assert.match(String(request.parameters.systemPrompt), /默认新创作仍须满足表现力规则/);
  }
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
