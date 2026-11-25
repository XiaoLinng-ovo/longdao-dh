import assert from 'node:assert/strict';
import {test} from 'node:test';
import {contentBudget,requireContentAdaptation,trustedReferenceDuration,validateContentAdaptation} from '../apps/server/src/infrastructure/original-adaptation.ts';
import {originalPrompt,validateOriginalPlan} from '../apps/server/src/infrastructure/original-plan.ts';
import {auditFissionFacts,fissionImageEvidence} from '../apps/server/src/infrastructure/fission-facts.ts';
import {presentAdaptationSummary} from '../apps/server/src/modules/fission-adaptation-summary.ts';
import {defaultRecreationOptions} from '../apps/server/src/infrastructure/recreation-options.ts';

const brief={name:'白色水杯',appearance:'白色杯身',facts:['容量500ml','白色外观'],imageAssetIds:['10000000-0000-0000-0000-000000000001'],prohibitedClaims:''};
const shot={index:1,durationSeconds:5,visual:'明亮桌面上转动白杯',videoPrompt:'白杯缓缓转动，无字无声',voiceover:'容量五百毫升',subtitle:'容量500ml',sellingPoint:'容量500ml',factIds:[1]};
const adaptation={strategyVersion:1,sourceDurationSeconds:38,targetDurationSeconds:5,coreObjective:'一次容量展示',selectedFactIds:[1],retainedMethods:['demonstration'],
  omittedMethods:[{method:'hookPattern',reason:'time-budget'},{method:'pacing',reason:'optional-expression'},{method:'conversion',reason:'insufficient-evidence'}],actionOutline:[{shotIndex:1,action:'连续缓缓转动一次'}]};
const raw={title:'桌面白杯',creativeConcept:'直接展示容量',adaptationNotes:'借鉴展示方法，新写短片',shots:[shot],adaptation};
const method={hookPattern:'问题开头',pacing:'快速',demonstration:'特写',conversion:'查看详情',reusableTechniques:['展示'],avoidCopying:['身份']};
test('38s to 5s carries explicit budget and trusted duration, without forcing a long-form structure',()=>{
  const prompt=JSON.parse(originalPrompt('storyboard',{productBrief:brief,creativeMethod:method,durationSeconds:5,sourceDurationSeconds:38}).userPrompt);
  assert.equal(prompt.sourceDurationSeconds,38);assert.equal(prompt.contentBudget.maxShots,1);assert.equal(prompt.contentBudget.maxCoreObjectives,1);
  assert.equal(prompt.contentBudget.speechSoftLimit,20);assert.match(prompt.adaptationInstruction,/一个核心表达/);
  const plan=validateOriginalPlan(raw,brief,'',[],5);requireContentAdaptation(plan,1,38);
  assert.deepEqual(plan.adaptation?.selectedFactIds,[1]);
});
test('8s and unknown sources obey the same target budget and never fabricate duration',()=>{
  assert.equal(contentBudget(5).speechSoftLimit,20);
  for(const sourceDurationSeconds of [8,null]){
    const plan=validateOriginalPlan({...raw,adaptation:{...adaptation,sourceDurationSeconds}},brief,'',[],5);
    requireContentAdaptation(plan,1,sourceDurationSeconds);
  }
  for(const bad of [0,-1,'38',Infinity,NaN,601])assert.equal(trustedReferenceDuration(bad),null);
  const prompt=JSON.parse(originalPrompt('storyboard',{productBrief:brief,creativeMethod:method,durationSeconds:5,sourceEvidence:{durationSeconds:38}}).userPrompt);
  assert.equal(prompt.sourceDurationSeconds,null);
});
test('five-second split shots are rejected for both generated and manually edited plans',()=>{
  assert.throws(()=>validateOriginalPlan({...raw,shots:[{...shot,durationSeconds:2},{...shot,durationSeconds:3}]},brief,'',[],5),/5 秒成片/);
  const {adaptation:_,...legacy}=raw;
  assert.doesNotThrow(()=>validateOriginalPlan({...legacy,shots:[{...shot,durationSeconds:2},{...shot,durationSeconds:3}]},brief,'',[],5));
});
test('malformed decisions, drifted facts, actions and policy are blocked before confirmation',()=>{
  for(const patch of [{selectedFactIds:[1,2]},{selectedFactIds:[2]},{retainedMethods:['hookPattern']},{omittedMethods:[]},
    {actionOutline:[]},{actionOutline:[{shotIndex:2,action:'转动'}]},{strategyVersion:2},{targetDurationSeconds:10},{sourceDurationSeconds:'38'}]){
    assert.throws(()=>validateContentAdaptation({...adaptation,...patch},[shot],2),{code:'ORIGINAL_ADAPTATION_INVALID'});
  }
  assert.throws(()=>requireContentAdaptation({},1),/计划缺失/);
  const plan=validateOriginalPlan(raw,brief);
  assert.throws(()=>requireContentAdaptation(plan,1,39),/参考时长/);
  assert.doesNotThrow(()=>requireContentAdaptation({},undefined));
});
test('voice and subtitle have independent hard budgets, including muted output and language-specific units',()=>{
  for(const field of ['voiceover','subtitle'])assert.throws(()=>validateOriginalPlan({...raw,shots:[{...shot,[field]:'字'.repeat(26)}]},brief,'',[],5),/阅读预算/);
  const settings={...defaultRecreationOptions({durationSeconds:5,size:'720x1280'}),voiceover:false};
  assert.throws(()=>validateOriginalPlan({...raw,shots:[{...shot,subtitle:'字'.repeat(26)}]},brief,'',[],5,settings),/阅读预算/);
  const english={...settings,language:'en-US'};
  assert.equal(contentBudget(5,english).textUnit,'words');
  assert.throws(()=>validateContentAdaptation(adaptation,[{...shot,voiceover:Array(13).fill('word').join(' ')}],2,english),/阅读预算/);
  assert.equal(contentBudget(10).maxCoreObjectives,2);assert.equal(contentBudget(30).maxCoreObjectives,3);
});
test('edited short scripts report the effective limit and failing field without first suggesting the looser legacy limit',()=>{
  for(const count of [26,30,34]){
    assert.throws(()=>validateOriginalPlan({...raw,shots:[{...shot,voiceover:'字'.repeat(count)}]},brief,'',[],5),
      error=>error instanceof Error&&error.message.includes(`口播有 ${count} 字`)&&error.message.includes('5 秒最多 25 字'));
  }
  assert.throws(()=>validateOriginalPlan({...raw,shots:[{...shot,subtitle:'字'.repeat(30)}]},brief,'',[],5),/字幕有 30 字.*5 秒最多 25 字/);
  assert.doesNotThrow(()=>validateOriginalPlan({...raw,shots:[{...shot,voiceover:'字'.repeat(25),subtitle:'字'.repeat(25)}]},brief,'',[],5));
  const {adaptation:_,...legacy}=raw;
  assert.doesNotThrow(()=>validateOriginalPlan({...legacy,shots:[{...shot,voiceover:'字'.repeat(30)}]},brief,'',[],5));
  assert.throws(()=>validateOriginalPlan({...legacy,shots:[{...shot,voiceover:'字'.repeat(34)}]},brief,'',[],5),/5 秒最多 30 字/);
});
test('adapted scripts do not also apply legacy UTF-16 or English character limits',()=>{
  const voiceover='字'.repeat(24)+'😀';
  assert.doesNotThrow(()=>validateOriginalPlan({...raw,shots:[{...shot,voiceover:'  '+voiceover+'  \n  '}]},brief,'',[],5));
  const settings={...defaultRecreationOptions({durationSeconds:5,size:'720x1280'}),language:'en-US',voiceover:false};
  const english=Array(10).fill('demonstration').join(' ');
  assert.doesNotThrow(()=>validateOriginalPlan({...raw,shots:[{...shot,voiceover:english,subtitle:english}]},brief,'',[],5,settings));
  const {adaptation:_,...legacy}=raw;
  assert.throws(()=>validateOriginalPlan({...legacy,shots:[{...shot,voiceover:english}]},brief,'',[],5,settings),/英语文本过长/);
});
const evidence=fissionImageEvidence([{bytes:Buffer.from('fixture'),mimeType:'image/jpeg'}]);
const request={workspaceId:'w',taskId:'t',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{}};
const review={requiredFit:true,actionFeasible:true,narrativeComplete:true,readable:true,planConsistent:true};
const provider=(output:unknown)=>({name:'fixture',capabilities:{taskTypes:['storyboard']},async generate(){return {status:'succeeded' as const,outputReferences:{structured:output}};}});
test('semantic audit requires explicit content review, unavailable service is not approval',async()=>{
  const plan=validateOriginalPlan(raw,brief);
  await assert.rejects(()=>auditFissionFacts(provider({approved:true,issues:[]}),request,brief,plan,[],evidence),{code:'FISSION_FACT_CHECK_UNAVAILABLE'});
  for(const key of Object.keys(review))await assert.rejects(()=>auditFissionFacts(provider({approved:true,issues:[],contentReview:{...review,[key]:false}}),request,brief,plan,[],evidence),/延长/);
  await assert.doesNotReject(()=>auditFissionFacts(provider({approved:true,issues:[],contentReview:review}),request,brief,plan,[],evidence));
});
test('ordinary-benefit reminders do not replace real adaptation checks or require summary repetition',async()=>{
  const plan=validateOriginalPlan({...raw,shots:[{...shot,voiceover:'保暖又好看'}],logicSteps:[{title:'展示',description:'仅展示商品，不做量化效果推断'}]},brief);
  const received:any[]=[];
  const auditProvider={...provider(null),async generate(input:any){received.push(input);return {status:'succeeded' as const,outputReferences:{structured:{approved:true,issues:[],warnings:['保暖待商品说明核实'],contentReview:review}}};}};
  const result=await auditFissionFacts(auditProvider,request,brief,plan,[],evidence);
  assert.equal(result.shots[0].voiceover,'保暖又好看');assert.deepEqual(result.claimWarnings,['保暖待商品说明核实']);
  assert.match(received[0].parameters.systemPrompt,/不能因为取舍说明未逐句复述/);
  await assert.rejects(()=>auditFissionFacts(provider({approved:true,issues:[],warnings:['保暖待核实'],contentReview:{...review,planConsistent:false}}),request,brief,plan,[],evidence),{code:'FISSION_FACT_CHECK_FAILED'});
});
test('version summary uses actual decisions and confirmed product facts, not free model/reference prose',()=>{
  const plan=validateOriginalPlan({...raw,adaptation:{...adaptation,coreObjective:'SECRET_MODEL_PROSE'}},brief);
  const summary=presentAdaptationSummary({reference:{evidence:{},method:{demonstration:'SECRET_REFERENCE'}},hasScript:true,current:false,plans:[plan],brief});
  assert.equal(summary.variants?.[0].sourceDurationSeconds,38);assert.equal(summary.variants?.[0].targetDurationSeconds,5);
  assert.deepEqual(summary.variants?.[0].coreFacts,['容量500ml']);
  assert.equal(summary.variants?.[0].omittedMethods[0].reason,'目标时长有限');
  assert.ok(!JSON.stringify(summary).includes('SECRET_'));
});
