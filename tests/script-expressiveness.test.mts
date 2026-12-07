import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertScriptExpressiveness, hasExplicitPacingStyle, ScriptExpressivenessError } from '../apps/server/src/infrastructure/script-expressiveness.js';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.js';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.js';
import { extractStructuredOutput } from '../apps/server/src/workers/generation-output.js';
import { scriptValidationRetryFeedback } from '../apps/server/src/infrastructure/quality-resilience.js';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.js';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.js';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.js';

const brief={name:'水杯',appearance:'白色',facts:['白色杯身'],imageAssetIds:[],prohibitedClaims:''};
function plan(dynamic=true):OriginalPlan {
  const shots=[{index:1,durationSeconds:9,visual:'打开杯盖，转动杯身，展示整体',videoPrompt:'打开杯盖，转动杯身，展示整体',voiceover:'停顿一下，看看杯子',sellingPoint:'白色杯身',factIds:[1]}];
  const production=originalProductionExample(shots,brief);
  if(dynamic)production.storyTimeline.beats=Array.from({length:4},(_,index)=>({...production.storyTimeline.beats[0],id:'b'+index,
    range:{startSeconds:index*2.25,endSeconds:(index+1)*2.25},action:['打开杯盖','转动杯身','展示杯沿','展示整体'][index],
    camera:{framing:index%2?'close-up' as const:'medium' as const,movement:'push-in' as const,target:'杯身'}}));
  return {title:'展示',creativeConcept:'新创作',adaptationNotes:'展示',publishCopy:'看看',...production,shots};
}
const input:AiGenerateInput={workspaceId:'w',taskId:'t',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{},parameters:{
  productBrief:brief,creativeMethod:{hookPattern:'展示',pacing:'短快',demonstration:'细节',conversion:'看看',reusableTechniques:['展示'],avoidCopying:['原话']},
  durationSeconds:9,scriptExpressivenessVersion:1}};
function provider(generate:AiProvider['generate']):AiProvider{return {name:'fixture',capabilities:{taskTypes:['storyboard']},generate};}

test('actual framing changes meet ceil(duration/3), repeated labels and long empty shots do not',()=>{
  assert.doesNotThrow(()=>assertScriptExpressiveness(plan()));
  assert.throws(()=>assertScriptExpressiveness(plan(false)),{code:'SCRIPT_EXPRESSIVENESS_FAILED'});
  const repeated=plan();repeated.storyTimeline!.beats.forEach(beat=>{beat.camera.framing='medium';beat.visual='中景、近景、特写';});
  assert.throws(()=>assertScriptExpressiveness(repeated),/实际景别切换0次/);
  const fractional=plan();fractional.shots[0].durationSeconds=10;
  assert.throws(()=>assertScriptExpressiveness(fractional),/至少需要4次/);
});
test('new default example has a dynamic timeline while explicit long takes and legacy examples remain intact',()=>{
  const dynamic=JSON.parse(originalPrompt('storyboard',input.parameters).userPrompt).requiredOutput;
  assert.equal(dynamic.storyTimeline.beats.length,4);
  assert.doesNotThrow(()=>assertScriptExpressiveness(dynamic));
  const explicit=JSON.parse(originalPrompt('storyboard',{...input.parameters,creativeInstructions:{user:'固定机位，长镜头'}}).userPrompt).requiredOutput;
  assert.equal(explicit.storyTimeline.beats.length,1);
  const director=originalPrompt('storyboard',{...input.parameters,directorPlanVersion:1});
  const shot=JSON.parse(director.userPrompt).requiredOutput.shots[0].shotPlan;
  assert.equal(shot.actionBeats.length,4);
  assert.equal(shot.actionBeats[0].start,0);
  assert.equal(shot.actionBeats.at(-1).end,9);
  assert.equal(shot.cameraPlan.speed,'moderate');
  assert.doesNotMatch(director.systemPrompt,/可一项覆盖整镜|不规定变化频率/);
  assert.doesNotMatch(director.userPrompt,/不强制新增动作/);
});
test('visual slow keywords reject, spoken text and negative directives do not',()=>{
  for(const word of ['缓慢','静止','停顿','定格','slowly']){
    const value=plan();value.storyTimeline!.beats[1].action=word+'展示商品';
    assert.throws(()=>assertScriptExpressiveness(value),ScriptExpressivenessError);
  }
  const value=plan();value.shots[0].visual='不要缓慢展示，立即打开杯盖';
  assert.doesNotThrow(()=>assertScriptExpressiveness(value));
  value.shots[0].camera='slow / pull-out';assert.throws(()=>assertScriptExpressiveness(value),ScriptExpressivenessError);
  for(const visual of ['not slow; open the lid','do not slowly move; open the lid','避免静态展示，打开杯盖','连续动作不停顿','不要静止或定格，接着展示杯沿']) {
    value.shots[0].camera='推进';value.shots[0].visual=visual;
    assert.doesNotThrow(()=>assertScriptExpressiveness(value));
  }
  value.shots[0].visual='不要缓慢但最后定格展示';
  assert.throws(()=>assertScriptExpressiveness(value),ScriptExpressivenessError);
});
test('only explicit user style overrides defaults, never model-selected style or a negation',()=>{
  for(const user of ['固定机位，长镜头','慢节奏展示','slow motion']) {
    assert.equal(hasExplicitPacingStyle({user}),true);
    assert.doesNotThrow(()=>assertScriptExpressiveness(plan(false),{user}));
  }
  assert.equal(hasExplicitPacingStyle({user:'不要慢动作，不要固定机位，采用快剪'}),false);
  assert.equal(hasExplicitPacingStyle({user:'not slow motion; fast cuts'}),false);
  assert.throws(()=>assertScriptExpressiveness(plan(false),{user:'商品事实不能修改'}),ScriptExpressivenessError);
});
test('generation rejects weak draft before audit/checkpoint and rewrites with exact feedback',async()=>{
  let calls=0,audits=0;const saved:unknown[]=[];
  const result=await generateOriginalPlans(provider(async request=>{
    const data=JSON.parse(String(request.parameters.userPrompt));
    assert.match(data.expressivenessRequirement,/高动态/);
    if(calls)assert.match(data.validationFeedback,/表现力不合格.*实际景别切换/);
    return {status:'succeeded',outputReferences:{structured:plan(calls++>0)}};
  }),input,1,[],undefined,async versions=>{saved.push(versions);},async candidate=>{audits++;return candidate as OriginalPlan;});
  assert.equal(calls,2);assert.equal(audits,1);assert.equal(saved.length,1);
  assert.doesNotThrow(()=>assertScriptExpressiveness(extractStructuredOutput(result) as OriginalPlan));
});
test('three weak drafts fail hard without checkpointing or unlimited generation',async()=>{
  let calls=0,saved=0;
  await assert.rejects(generateOriginalPlans(provider(async()=>{calls++;return {status:'succeeded',outputReferences:{structured:plan(false)}};}),input,1,[],undefined,async()=>{saved++;}),ScriptExpressivenessError);
  assert.equal(calls,3);assert.equal(saved,0);
  assert.match(scriptValidationRetryFeedback(new ScriptExpressivenessError('表现力不合格'))!,/表现力不合格/);
});
test('audit cannot weaken a valid candidate and bypass the hard gate',async()=>{
  let calls=0,audits=0,saved=0;
  await assert.rejects(generateOriginalPlans(provider(async()=>{calls++;return {status:'succeeded',outputReferences:{structured:plan()}};}),input,1,[],undefined,async()=>{saved++;},async()=>{audits++;return plan(false);}),ScriptExpressivenessError);
  assert.equal(calls,3);assert.equal(audits,3);assert.equal(saved,0);
});
test('pending weak draft is cleared and repaired, confirmed existing versions stay untouched',async()=>{
  const existing=plan(false);let cleared=0,calls=0;
  const result=await generateOriginalPlans(provider(async()=>{calls++;return {status:'succeeded',outputReferences:{structured:plan()}};}),input,2,[existing],undefined,undefined,undefined,plan(false),async()=>{cleared++;});
  assert.equal(cleared,1);assert.equal(calls,1);
  assert.deepEqual(extractStructuredOutput(result)!.variants[0],existing);
});
