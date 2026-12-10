import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { comprehensiveFingerprint } from '../apps/server/src/workers/draft-first-plans.ts';
import { validateStoryboardDraft } from '../apps/server/src/infrastructure/storyboard-draft.ts';
import { validateStoryboardExecution } from '../apps/server/src/infrastructure/storyboard-draft.ts';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';
import { compileVideoGenerationPlan } from '../apps/server/src/infrastructure/original-generation-clips.ts';
import { originalShotPrompt } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { nativeAudioDirection, COMPILED_ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import { analysisRequestPolicy } from '../apps/server/src/infrastructure/ai-providers/analysis-policy.ts';
import { creativeRequestLimitsFor } from '../apps/server/src/modules/creative-request-journal.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';

const brief={name:'测试商品',facts:['容量500ml'],appearance:'白色杯身',imageAssetIds:[],prohibitedClaims:'',revision:'1'};
const input:AiGenerateInput={workspaceId:'fixture',taskId:'fixture',taskType:'storyboard',model:'fixture',provider:'fixture',inputReferences:{},parameters:{
  draftFirstVersion:1,creativePolicyVersion:1,referenceAdaptationVersion:1,scriptExpressivenessVersion:1,
  productBrief:brief,creativeMethod:{hookPattern:'动作开场',pacing:'快',demonstration:'细节',conversion:'看商品',reusableTechniques:['景别切换'],avoidCopying:['原文']},
  requiredFacts:['EO工艺由用户提供','鞋跟结构由用户提供'],durationSeconds:30,sourceEvidence:{transcript:{text:'参考资料'}},
  creativeInstructions:{system:'后台要求',user:'我的创作设置'},productImageFingerprint:'image-1'}};
const draft=()=>({title:'可编辑稿',creativeConcept:'场景表达',adaptationNotes:'按要求创作',publishCopy:'',claimWarnings:['工艺由用户提供，未独立核实'],
  shots:[{durationSeconds:5,visual:'缓慢平移，静止展示',videoPrompt:'杯身',voiceover:'这是一段很长的口播'.repeat(50),sellingPoint:'用户必写工艺',factIds:[1]}]});
function fake(calls:AiGenerateInput[], script:unknown=draft()):AiProvider {return {name:'fixture',capabilities:{taskTypes:[]},generate:async request=>{
  calls.push(request);
  return {status:'succeeded',costAmountNumber:1,costCurrency:'CNY',providerRequestId:'r'+calls.length,outputReferences:{structured:request.taskType==='creative-screening'
    ?{prompt:'完整综合提示词，保留EO工艺和鞋跟结构',advisoryNotes:['原文卖点未核实；30秒不能充分展示全部要求']}:script}};
}};}

test('comprehensive-prompt drafts preserve internal cuts as one Seedance clip and normalize later clip offsets',async()=>{
  const parameters={...input.parameters,directorPlanVersion:1,videoGenerationModel:'seedance-2.0',durationSeconds:24};
  const value=JSON.parse(originalPrompt('storyboard',parameters).userPrompt).requiredOutput;
  const first=structuredClone(value.shots[0].shotPlan);
  first.durationSeconds=12;
  first.actionBeats=[0,2,4,6,8,10].map(start=>({start,end:start+2,action:'切换景别展示商品',endState:'商品清晰可见'}));
  const second=structuredClone(first);
  second.actionBeats=second.actionBeats.map((beat:any)=>({...beat,start:beat.start+12,end:beat.end+12}));
  value.shots=[{shotPlan:first},{shotPlan:second}];
  const calls:AiGenerateInput[]=[];
  const result=await generateOriginalPlans(fake(calls,value),{...input,parameters},1);
  assert.deepEqual(calls.map(call=>call.taskType),['creative-screening','storyboard']);
  const plan=(result.outputReferences!.structured as any).variants[0];
  assert.equal(plan.shots.length,2);
  assert.deepEqual(plan.shots.map((shot:any)=>shot.durationSeconds),[12,12]);
  assert.deepEqual(plan.shots[1].shotPlan.actionBeats.map((beat:any)=>[beat.start,beat.end]),[[0,2],[2,4],[4,6],[6,8],[8,10],[10,12]]);
  assert.ok(!plan.claimWarnings.some((warning:string)=>warning.includes('执行计划待完善')));
  const execution=compileVideoGenerationPlan([plan],'seedance-2.0');
  assert.equal(execution.requestCount,2,'twelve internal beats are two clips, not twelve requests');
  assert.equal(execution.totalRequestedSeconds,24);
  for(const shot of plan.shots){
    const prompt=JSON.parse(originalShotPrompt(shot,brief,false,nativeAudioDirection(plan,undefined,COMPILED_ORIGINAL_EXECUTION_POLICY)));
    assert.equal(prompt.generationScope.requestCount,1);
    assert.equal(prompt.generationScope.durationSeconds,12);
    assert.equal(prompt.generationScope.internalCutsAllowed,true);
  }
  assert.equal(second.actionBeats[0].start,12,'normalization must not edit the original model response');
  const replay=validateStoryboardDraft(plan,brief);
  assert.deepEqual(replay.shots,plan.shots);
});

test('one integration and one script, no audit or content rewrite, and draft is delivered despite editorial issues',async()=>{
  const calls:AiGenerateInput[]=[];let audits=0;let saved:unknown;
  const result=await generateOriginalPlans(fake(calls),input,1,[],undefined,undefined,async()=>{audits++;throw new Error('must not audit');},undefined,undefined,{save:async value=>{saved=value;}});
  assert.equal(result.status,'succeeded');assert.equal(calls.length,2);assert.equal(audits,0);
  assert.equal(result.costAmountNumber,2);assert.ok(saved);
  const output=result.outputReferences!.structured as any;
  assert.equal(output.draftFirstVersion,1);assert.equal(output.variants[0].shots[0].voiceover,draft().shots[0].voiceover);
  assert.ok(output.variants[0].claimWarnings.includes('工艺由用户提供，未独立核实'));
  const integration=JSON.parse(String(calls[0].parameters.userPrompt));
  assert.deepEqual(integration.requiredFacts,input.parameters.requiredFacts);assert.deepEqual(integration.creativeInstructions,input.parameters.creativeInstructions);
  assert.equal(integration.sourceEvidence.transcript.text,'参考资料');assert.equal(integration.productBrief.name,brief.name);
  assert.match(String(calls[1].parameters.userPrompt),/完整综合提示词/);
  assert.equal(result.metadata!.automaticAuditCount,0);
});

test('same saved prompt is reused across explicit regeneration and user edits without another integration call',async()=>{
  const calls:AiGenerateInput[]=[];const fingerprint=comprehensiveFingerprint(input);
  const edited={version:1,fingerprint,prompt:'用户编辑后的综合提示词',advisoryNotes:[]};
  const result=await generateOriginalPlans(fake(calls),{...input,parameters:{...input.parameters,cachedComprehensiveBrief:edited}},1);
  assert.equal(result.status,'succeeded');assert.equal(calls.length,1);assert.equal(calls[0].taskType,'storyboard');
  assert.match(String(calls[0].parameters.userPrompt),/用户编辑后的综合提示词/);
});

test('story expression guidance reaches both existing requests without changing sources or delivery',async()=>{
  const calls:AiGenerateInput[]=[];
  const value=draft();
  const result=await generateOriginalPlans(fake(calls,value),input,1);
  assert.deepEqual(calls.map(c=>c.taskType),['creative-screening','storyboard']);
  const integration=String(calls[0].parameters.systemPrompt);
  assert.match(integration,/【叙事方向整合】/);
  assert.match(integration,/人物目标、互动关系、悬念、信息揭示顺序和情绪变化/);
  assert.match(integration,/证据缺失不补造原片情节/);
  assert.match(integration,/将方向直接融入原有prompt文本，不增加字段/);
  const script=String(calls[1].parameters.systemPrompt);
  for(const instruction of ['【内容表达增强设置】','行动有原因、前后有变化','不要人物刚遇问题就转身念包装',
    '对白符合人物身份、关系和当下处境','不得包装为真实买家经历','不新增硬性景别次数',
    '不是新增拒绝或自动重写条件','shots数组的每一项代表一次视频生成请求'])assert.ok(script.includes(instruction),instruction);
  const sources=JSON.parse(String(calls[1].parameters.userPrompt)).sources;
  assert.deepEqual(sources.requiredFacts,input.parameters.requiredFacts);
  assert.deepEqual(sources.creativeInstructions,input.parameters.creativeInstructions);
  assert.deepEqual(sources.sourceEvidence,input.parameters.sourceEvidence);
  assert.equal(calls[1].parameters.outputContract.name,'editable_script_v1');
  const plan=(result.outputReferences!.structured as any).variants[0];
  assert.equal(plan.shots[0].visual,value.shots[0].visual);
  assert.equal(plan.shots[0].voiceover,value.shots[0].voiceover);
  assert.equal(result.metadata!.automaticAuditCount,0);
  assert.equal(result.metadata!.formatRetries,0);
});

test('cached briefs receive expression guidance without reintegration or rewriting explicit styles',async()=>{
  for(const style of ['纯展示、无人出镜、慢节奏、无配音','英文对白，逐字保留指定台词']) {
    const parameters={...input.parameters,creativeInstructions:{system:'后台要求',user:style},
      durationSeconds:12,videoGenerationModel:'seedance-2.0'};
    const request={...input,parameters};
    const cached={version:1,fingerprint:comprehensiveFingerprint(request),prompt:'用户已编辑的旧综合提示词',advisoryNotes:[]};
    const calls:AiGenerateInput[]=[];
    const value=draft();value.shots[0].durationSeconds=12;value.shots[0].voiceover='';
    const result=await generateOriginalPlans(fake(calls,value),{...request,parameters:{...parameters,cachedComprehensiveBrief:cached}},1);
    assert.equal(calls.length,1);
    assert.equal(calls[0].taskType,'storyboard');
    const policy=String(calls[0].parameters.systemPrompt);
    assert.match(policy,/【内容表达增强设置】/);
    assert.match(policy,/纯展示、无人出镜、克制、慢节奏、无配音、语言或逐字台词时优先遵循/);
    assert.match(policy,/不强制增加第二个人物，不为剧情新增配音/);
    assert.match(policy,/不擅自删减、改义或绕过指定渠道及逐字保留要求/);
    const payload=JSON.parse(String(calls[0].parameters.userPrompt));
    assert.deepEqual(payload.comprehensiveBrief,cached);
    assert.deepEqual(payload.sources.creativeInstructions,parameters.creativeInstructions);
    assert.deepEqual(Object.keys(payload).sort(),['comprehensiveBrief','existingStoryboards','requestedVariantCount','sources','variantIndex','videoGeneration']);
    const plan=(result.outputReferences!.structured as any).variants[0];
    assert.equal(plan.shots.length,1);
    assert.equal(plan.shots[0].durationSeconds,12);
    assert.equal(plan.shots[0].voiceover,'');
    assert.equal(compileVideoGenerationPlan([plan],'seedance-2.0').requestCount,1);
  }
});

test('multiple variants share exactly one integration, with one script request each',async()=>{
  const calls:AiGenerateInput[]=[];const result=await generateOriginalPlans(fake(calls),input,3);
  assert.equal(result.status,'succeeded');assert.equal(calls.filter(c=>c.taskType==='creative-screening').length,1);
  assert.equal(calls.filter(c=>c.taskType==='storyboard').length,3);
});

test('checkpoint cache is stable across JSON object ordering and excludes task identity',()=>{
  const reordered={...input,taskId:'new-task',parameters:{...input.parameters,productBrief:Object.fromEntries(Object.entries(brief).reverse())}};
  assert.equal(comprehensiveFingerprint(input),comprehensiveFingerprint(reordered));
  for(const patch of [{requiredFacts:['改变卖点']},{productImageFingerprint:'image-2'},{durationSeconds:60},{comprehensivePromptRevision:1},
    {creativeInstructions:{system:'新后台提示词'}},{systemPrompt:'新后台系统提示词'},{userPrompt:'新后台用户提示词'},{recreationOptions:{language:'en-US'}},{creativeModelFingerprint:'new-config'}])
    assert.notEqual(comprehensiveFingerprint(input),comprehensiveFingerprint({...input,parameters:{...input.parameters,...patch}}));
});

test('stale prompt cache triggers fresh integration and never silently uses edited old prompt',async()=>{
  const calls:AiGenerateInput[]=[];
  await generateOriginalPlans(fake(calls),{...input,parameters:{...input.parameters,cachedComprehensiveBrief:{version:1,fingerprint:'old',prompt:'旧提示词',advisoryNotes:[]}}},1);
  assert.equal(calls.length,2);assert.doesNotMatch(String(calls[1].parameters.userPrompt),/旧提示词/);
});

test('malformed result and unknown execution never trigger another script request',async()=>{
  const calls:AiGenerateInput[]=[];
  await assert.rejects(generateOriginalPlans(fake(calls,{title:'missing shots'}),input,1));assert.equal(calls.length,2);
  const requests:AiGenerateInput[]=[];
  const provider=fake(requests);const original=provider.generate;
  provider.generate=async r=>{if(r.taskType==='storyboard'){requests.push(r);throw new Error('unknown execution');}return original(r);};
  await assert.rejects(generateOriginalPlans(provider,input,1),/unknown execution/);assert.equal(requests.length,2);
});

test('schema-invalid but parseable model work is delivered as a draft without another paid call',async()=>{
  const calls:AiGenerateInput[]=[];const provider=fake(calls);const generate=provider.generate;
  provider.generate=async r=>{const result=await generate(r);return r.taskType==='storyboard'?{...result,status:'failed',metadata:{errorCode:'AI_OUTPUT_SCHEMA_INVALID'}}:result;};
  assert.equal((await generateOriginalPlans(provider,input,1)).status,'succeeded');assert.equal(calls.length,2);
});

test('draft retains malformed execution data for editing rather than rejecting or silently replacing it',()=>{
  const value={...draft(),shots:[{...draft().shots[0],shotPlan:{version:1},durationSeconds:0}]};
  const output=validateStoryboardDraft(value,brief);
  assert.deepEqual(output.shots[0].shotPlan,{version:1});assert.equal(output.shots[0].durationSeconds,0);
  assert.ok(output.claimWarnings!.some(s=>s.includes('执行计划待完善')));
  assert.equal(value.shots[0].voiceover,output.shots[0].voiceover);
});

test('new policy has no audit budget or automatic rewrite budget, legacy limits stay unchanged',()=>{
  assert.deepEqual(creativeRequestLimitsFor(input.parameters),{concept:1,script:1,audit:0});
  assert.deepEqual(creativeRequestLimitsFor({}),{concept:1,script:3,audit:3});
});

test('confirmed complete scripts used by video generation never trigger integration or new scripts',async()=>{
  const calls:AiGenerateInput[]=[];
  const existing=[validateStoryboardDraft(draft(),brief)];
  const result=await generateOriginalPlans(fake(calls),{...input,taskType:'batch-fission'},1,existing);
  assert.equal(result.status,'succeeded');assert.equal(calls.length,0);
});

test('missing editorial coverage is not a video execution gate, but broken timing remains a gate',()=>{
  const value=JSON.parse(originalPrompt('storyboard',{...input.parameters,durationSeconds:5}).userPrompt).requiredOutput;
  value.storyTimeline.sellingPointCoverage=[];value.adaptation={};value.referenceAdaptation={};
  assert.doesNotThrow(()=>validateStoryboardExecution(value,brief,'',[],5));
  const broken=structuredClone(value);broken.shots[0].durationSeconds=0;
  assert.throws(()=>validateStoryboardExecution(broken,brief,'',[],5));
});

test('incomplete auxiliary metadata cannot crash a draft summary and original data is retained',()=>{
  const value={...draft(),adaptation:{},creativeBible:{},storyTimeline:{},productionTips:[null],performanceDirection:{invalid:true}};
  const output=validateStoryboardDraft(value,brief) as any;
  assert.ok(Array.isArray(output.adaptation?.selectedFactIds)||output.adaptation===undefined);
  assert.equal(output.storyTimeline,undefined);assert.deepEqual(output.uncompiledMetadata.storyTimeline,{});
  assert.equal(output.productionTips,undefined);assert.deepEqual(output.uncompiledMetadata.productionTips,[null]);
});

test('simple script has no director document or reading-speed gate, and twelve seconds is one request',async()=>{
  const calls:AiGenerateInput[]=[];
  const value=draft();value.shots[0].durationSeconds=12;value.shots[0].visual='0-2秒近景，2-4秒转场，4-12秒静止展示';
  const result=await generateOriginalPlans(fake(calls,value),{...input,parameters:{...input.parameters,durationSeconds:12,videoGenerationModel:'seedance-2.0'}},1);
  const request=calls[1];
  assert.equal(request.parameters.outputContract.name,'editable_script_v1');
  assert.doesNotMatch(String(request.parameters.systemPrompt),/默认快节奏高动态/);
  const contract=request.parameters.outputContract.schema as any;
  assert.equal(contract.properties.creativeBible,undefined);assert.equal(contract.properties.shots.items.properties.shotPlan,undefined);
  const execution=validateStoryboardExecution((result.outputReferences!.structured as any).variants[0],brief,'',[],12);
  assert.equal(execution.shots[0].voiceover,value.shots[0].voiceover);
  assert.equal(compileVideoGenerationPlan([execution],'seedance-2.0').requestCount,1);
  const prompt=JSON.parse(originalShotPrompt(execution.shots[0],brief,false));
  assert.equal(prompt.generationScope.internalCutsAllowed,true);
});

test('Markdown is retained as editable work without parsing headings into paid requests',async()=>{
  const text='# 脚本\n## 0-2秒\n近景\n## 2-12秒\n转场后展示';
  const calls:AiGenerateInput[]=[];const provider=fake(calls);const generate=provider.generate;
  provider.generate=async r=>r.taskType==='creative-screening'?generate(r):(calls.push(r),{status:'failed',metadata:{errorCode:'AI_OUTPUT_JSON_INVALID'},outputReferences:{text}});
  const result=await generateOriginalPlans(provider,{...input,parameters:{...input.parameters,durationSeconds:12,videoGenerationModel:'seedance-2.0'}},1);
  const output=(result.outputReferences!.structured as any).variants[0];
  assert.equal(result.status,'succeeded');assert.equal(calls.length,2);assert.equal(output.sourceMarkdown,text);
  assert.equal(output.shots.length,1);assert.equal(output.shots[0].visual,text);assert.equal(output.shots[0].durationSeconds,12);
});

test('explicit revision reuses the saved brief and passes diagnostic data and the original script once',async()=>{
  const first=await generateOriginalPlans(fake([]),input,1);
  const saved=(first.outputReferences!.structured as any).comprehensiveBrief;
  const feedback={receipts:[{reason:'不允许的效果承诺'}],originalConfirmedStoryboard:draft()};
  const calls:AiGenerateInput[]=[];
  await generateOriginalPlans(fake(calls),{...input,parameters:{...input.parameters,cachedComprehensiveBrief:saved,rejectionFeedback:feedback}},1);
  assert.equal(calls.length,1);assert.deepEqual(JSON.parse(String(calls[0].parameters.userPrompt)).rejectionFeedback,feedback);
  assert.equal(comprehensiveFingerprint(input),comprehensiveFingerprint({...input,parameters:{...input.parameters,rejectionFeedback:feedback}}));
});

test('unrecoverable JSON syntax keeps the original text draft without retrying, but refusal and truncation are not completed scripts',async()=>{
  const first=await generateOriginalPlans(fake([]),input,1);
  const parameters={...input.parameters,cachedComprehensiveBrief:(first.outputReferences!.structured as any).comprehensiveBrief};
  for(const code of ['AI_OUTPUT_JSON_INVALID','AI_OUTPUT_REFUSED','AI_OUTPUT_TRUNCATED']) {
    let calls=0;const text='{"title":"脚本","shots":[{"visual":"展示商品"}';
    const provider:AiProvider={name:'fixture',capabilities:{taskTypes:[]},generate:async()=>{calls++;return {status:'failed',metadata:{errorCode:code},outputReferences:{text}};}};
    const result=await generateOriginalPlans(provider,{...input,parameters},1);
    assert.equal(calls,1);
    if(code==='AI_OUTPUT_JSON_INVALID'){
      assert.equal(result.status,'succeeded');
      assert.equal((result.outputReferences!.structured as any).variants[0].sourceMarkdown,text);
    } else {assert.equal(result.status,'failed');assert.equal(result.metadata!.errorCode,code);}
  }
});

test('draft-first transport never retries after timeout or unknown upstream result even without efficiency flag',()=>{
  for(const type of ['creative-screening','storyboard','batch-fission'])assert.equal(analysisRequestPolicy(type,{draftFirstVersion:1})?.maxRetries,0);
});
