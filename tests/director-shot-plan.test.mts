import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileDirectorShotPlan,validateDirectorShotPlan,type DirectorShotPlan } from '../apps/server/src/infrastructure/director-shot-plan.ts';
import { normalizeOriginalPlanDraft,validateOriginalPlan,originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalShotPrompt } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { nativeAudioDirection,COMPILED_ORIGINAL_EXECUTION_POLICY,compileSavedStoryboard } from '../apps/server/src/infrastructure/original-execution.ts';
import { projectEditedDirectorPlan,compileEditedStoryboard } from '../apps/web/src/pages/content-fission/director-shot-editor.ts';
const brief={name:'杯子',appearance:'白色杯子',facts:['容量500ml'],imageAssetIds:[],prohibitedClaims:''};
const director=():DirectorShotPlan=>({version:1,purpose:'展示刻度便于观察容量',durationSeconds:5,subject:'白色杯子与一只手',setting:'明亮桌面',productEvidenceRefs:[1],openingState:'杯子正面居中',
  actionBeats:[{start:0,end:3,action:'缓慢转动杯子半圈',endState:'刻度朝向观众'},{start:3,end:5,action:'手停止转动并保持刻度清晰',endState:'杯子静止'}],
  cameraPlan:{framing:'close-up',movement:'push-in',speed:'slow',target:'容量刻度'},endingState:'刻度清晰，稳住构图',performance:'只见手，自然轻柔',voiceover:'看这里五百毫升',
  delivery:{emotion:'自然介绍',emphasis:['五百毫升'],pauseAfter:['这里']},soundDesign:{music:'轻打击乐',effects:[]},editPlan:{transition:'cut',caption:'五百毫升'},continuityGroup:'杯子组1'});
const rawPlan=()=>({title:'容量展示',creativeConcept:'刻度演示',adaptationNotes:'独立创作',publishCopy:'查看规格',shots:[{shotPlan:director()}]});
test('fresh drafts inherit only missing director metadata and preserve exact execution directives',()=>{
  const complete=rawPlan();
  for(const version of [undefined,'1'])for(const durationSeconds of [undefined,'5']){
    const raw={...complete,shots:[{durationSeconds:5,shotPlan:{...director(),version,durationSeconds}}]};
    const normalized=normalizeOriginalPlanDraft(raw);
    assert.deepEqual(validateOriginalPlan(normalized,brief,'',[],5).shots[0].shotPlan,director());
    assert.equal(raw.shots[0].shotPlan.version,version);
  }
  const raw={...complete,shots:[{durationSeconds:5,shotPlan:{...director(),version:undefined}}]};
  assert.throws(()=>validateOriginalPlan(raw,brief),/shotPlan.version/);
  for(const change of [{version:2},{version:null},{durationSeconds:null},{durationSeconds:13},{overridePolicy:'ignore'}]){
    assert.throws(()=>validateOriginalPlan(normalizeOriginalPlanDraft({...complete,shots:[{shotPlan:{...director(),...change}}]}),brief));
  }
  assert.throws(()=>normalizeOriginalPlanDraft({...complete,shots:[{durationSeconds:3,shotPlan:director()}]}),/不一致/);
});
test('empty optional director fields do not invoke strict execution compilation for legacy drafts',()=>{
  const projection=compileDirectorShotPlan(director(),brief.facts).projection;
  for(const shotPlan of [null,{}]){
    const raw={...rawPlan(),shots:[{...projection,shotPlan}]};
    const result=validateOriginalPlan(normalizeOriginalPlanDraft(raw),brief,'',[],5);
    assert.equal(result.shots[0].shotPlan,undefined);
    assert.equal(result.shots[0].action,projection.action);
    assert.equal(result.shots[0].voiceover,director().voiceover);
  }
});
test('browser structured edits compile exactly to server projection without silently changing product evidence',()=>{
  for(const movement of ['static','push-in','pull-out','pan-left','pan-right','tilt-up','tilt-down','orbit','track'] as const){
    const plan=director();plan.subject='  杯子  ';plan.cameraPlan={...plan.cameraPlan,movement,speed:movement==='static'?'static':'slow'};plan.delivery.emphasis=[' 五百毫升 ',''];plan.productEvidenceRefs=[1,1];
    const browser=projectEditedDirectorPlan(plan),server=compileDirectorShotPlan(browser.shotPlan,brief.facts);
    const {sellingPoint:_facts,...projection}=server.projection;
    assert.deepEqual(browser,{shotPlan:server.plan,...projection});
    const bundle=compileEditedStoryboard({variants:[{shots:[{shotPlan:plan,sellingPoint:'容量500ml'}]}]});
    assert.equal(bundle.variants[0].shots[0].sellingPoint,'容量500ml');assert.deepEqual(bundle.variants[0].shots[0].shotPlan,server.plan);
  }
});
test('ShotPlan is the single source for displayed fields, native staging and compiled prompt',()=>{
  const raw=rawPlan();Object.assign(raw.shots[0],{visual:'另一场景',voiceover:'错误旧口播',videoPrompt:'另一场景'});
  const plan=validateOriginalPlan(raw,brief,'',[],5),shot=plan.shots[0],compiled=compileDirectorShotPlan(director(),brief.facts);
  assert.equal(shot.visual,compiled.projection.visual);assert.equal(shot.voiceover,director().voiceover);
  assert.deepEqual(shot.factIds,[1]);assert.equal(shot.shotPlan?.actionBeats.length,2);
  const prompt=JSON.parse(originalShotPrompt(shot,brief,false,nativeAudioDirection(plan,undefined,COMPILED_ORIGINAL_EXECUTION_POLICY)));
  assert.deepEqual(prompt.directorPlan.cameraPlan,director().cameraPlan);assert.deepEqual(prompt.directorPlan.actionBeats,director().actionBeats);
  assert.equal(prompt.audio.spokenScript,director().voiceover);assert.equal(prompt.audio.performanceDirection,compiled.projection.delivery);
  assert.equal(prompt.directorPlan.voiceover,undefined);assert.equal(prompt.directorPlan.editPlan,undefined);
  assert.equal(prompt.executionMappingSha256,compiled.hash);assert.equal(prompt.executionMapping.mapping.length,15);
  assert.equal(compileSavedStoryboard(plan).shots[0].videoPrompt,shot.videoPrompt);
  assert.ok(!JSON.stringify(prompt).includes('另一场景'));
});
test('ShotPlan rejects unsupported edit effects, unknown directives, uncovered beats and invalid camera semantics',()=>{
  const cases=[p=>p.editPlan.transition='dissolve',p=>p.editPlan.zoomTransition=true,p=>p.actionBeats[1].start=4,p=>p.actionBeats[1].end=4,
    p=>p.cameraPlan.speed='static',p=>p.cameraPlan.movement='spin-and-morph',p=>p.productEvidenceRefs=[2],p=>p.actionBeats[0].teleport=true,p=>p.overridePolicy='ignore'];
  for(const mutate of cases){const value=director();mutate(value);assert.throws(()=>validateDirectorShotPlan(value,1),{code:'SHOT_EXECUTION_UNSUPPORTED'});}
});
test('compiler hash changes with director intent, while repeated compilation is deterministic',()=>{
  const first=compileDirectorShotPlan(director(),brief.facts);assert.equal(compileDirectorShotPlan(director(),brief.facts).hash,first.hash);
  const next=director();next.cameraPlan.movement='pull-out';assert.notEqual(compileDirectorShotPlan(next,brief.facts).hash,first.hash);
  assert.equal(first.manifest.promises.characterIdentityGuaranteed,false);
});
test('new director prompt asks for structured actions and supported cuts only; old prompts remain unchanged',()=>{
  const parameters={productBrief:brief,creativeMethod:{hookPattern:'提问',pacing:'自然',demonstration:'实物',conversion:'了解',reusableTechniques:['展示'],avoidCopying:['原话']},durationSeconds:5,videoGenerationModel:'minimax-h3'};
  assert.equal(JSON.parse(originalPrompt('storyboard',parameters).userPrompt).requiredOutput.shots[0].shotPlan,undefined);
  const prompt=originalPrompt('storyboard',{...parameters,directorPlanVersion:1});
  assert.equal(JSON.parse(prompt.userPrompt).requiredOutput.shots[0].shotPlan.editPlan.transition,'cut');assert.match(prompt.systemPrompt,/唯一执行源/);
});
