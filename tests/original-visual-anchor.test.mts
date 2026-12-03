import assert from 'node:assert/strict';
import { test } from 'node:test';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalShotPrompt } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { compileSavedStoryboard, nativeAudioDirection, COMPILED_ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import { compileEditedStoryboard } from '../apps/web/src/pages/content-fission/director-shot-editor.ts';
import { compileDirectorShotPlan, type DirectorShotPlan } from '../apps/server/src/infrastructure/director-shot-plan.ts';
import { auditFissionFacts, fissionImageEvidence, factAuditVersion } from '../apps/server/src/infrastructure/fission-facts.ts';
import { marketingClaimPolicy } from '../apps/server/src/infrastructure/marketing-claims.ts';
import { originalVisualAnchorPolicy } from '../apps/server/src/infrastructure/original-visual-anchor.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';

const anchor = '固定木桌，左下角笔记本电脑，左侧窗户自然光';
const brief = { name:'条纹毛衣', appearance:'圆领条纹，与商品图一致', facts:['圆领条纹款'], prohibitedClaims:'', imageAssetIds:[] };
const method = {hookPattern:'场景共鸣', pacing:'快剪', demonstration:'平铺到手部到上身', conversion:'展示', reusableTechniques:['细节'], avoidCopying:['原片人物']};
const input: AiGenerateInput = {taskId:'t',workspaceId:'w',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{},parameters:{productBrief:brief,creativeMethod:method,durationSeconds:9,creativePolicyVersion:1}};
const evidence = fissionImageEvidence([{bytes:Buffer.from('fixture product-only image'),mimeType:'image/jpeg'}]);
const raw = () => ({title:'办公桌穿搭',creativeConcept:'平铺到手部到上身',adaptationNotes:'全新场景',publishCopy:'圆领条纹',globalVisualAnchor:anchor,
  shots:['凌乱的办公桌上平铺同款毛衣','手部拿起同款毛衣展示领口','疲惫的打工人穿着同款毛衣，温馨的灯光'].map((scene,index)=>({index:index+1,durationSeconds:3,visual:scene,videoPrompt:scene,voiceover:'圆领条纹',sellingPoint:'圆领条纹款',factIds:[1]}))});
const fixture = (run:(request:AiGenerateInput)=>unknown):AiProvider => ({name:'fixture',capabilities:{taskTypes:['storyboard']},async generate(request){return {status:'succeeded',outputReferences:{structured:run(request)}};}});
const director = ():DirectorShotPlan => ({version:1,purpose:'展示领口',durationSeconds:4,subject:'手与同款毛衣',setting:anchor,productEvidenceRefs:[1],openingState:'毛衣平铺',actionBeats:[{start:0,end:4,action:'提起领口展示',endState:'领口朝向镜头'}],cameraPlan:{framing:'close-up',movement:'static',speed:'static',target:'领口'},endingState:'领口清晰',performance:'手部自然',voiceover:'圆领条纹',delivery:{emotion:'自然',emphasis:[],pauseAfter:[]},soundDesign:{music:'',effects:[]},editPlan:{transition:'cut',caption:'圆领条纹'},continuityGroup:'桌面组'});

test('generation requests define the anchor first and distinguish fictional atmosphere from claims',()=>{
  const prompt=originalPrompt('storyboard',input.parameters),data=JSON.parse(prompt.userPrompt);
  assert.match(prompt.systemPrompt, /必须先输出creativeBible/);
  assert.deepEqual(Object.keys(data.requiredOutput).slice(0, 2), ['creativeBible', 'storyTimeline']);
  assert.ok(prompt.systemPrompt.includes(originalVisualAnchorPolicy));
  assert.ok(prompt.systemPrompt.includes(marketingClaimPolicy));
  for(const scene of ['凌乱的办公桌','疲惫的打工人','温馨的灯光'])assert.ok(prompt.systemPrompt.includes(scene));
  assert.match(prompt.systemPrompt,/商品平铺 -> 手部演示 -> 模特上身/);
});

test('one canonical anchor survives validation, JSON persistence, browser edits and server save compilation',()=>{
  const source=raw();Object.assign(source.shots[1],{globalVisualAnchor:'错误旧锚点'});
  const plan=validateOriginalPlan(source,brief,'',[],9);
  assert.ok(plan.shots.every(shot=>shot.globalVisualAnchor===anchor));
  const edited=compileEditedStoryboard(JSON.parse(JSON.stringify(plan)));
  edited.shots[0].visual='固定木桌上展示毛衣领口';
  const saved=validateOriginalPlan(compileSavedStoryboard(edited),brief,'',[],9);
  assert.equal(saved.globalVisualAnchor,anchor);
  assert.ok(saved.shots.every(shot=>shot.globalVisualAnchor===anchor));
  assert.equal(saved.shots[0].videoPrompt,edited.shots[0].visual);
});

test('native and silent video requests start with the same anchor without replacing shot-specific staging',()=>{
  const plan=validateOriginalPlan(raw(),brief,'',[],9);
  for(const audio of [undefined,nativeAudioDirection(plan)])for(const shot of plan.shots){
    const text=originalShotPrompt(shot,brief,false,audio),request=JSON.parse(text);
    assert.equal(Object.keys(request)[0],'globalVisualAnchor');
    assert.equal(request.globalVisualAnchor,'[全局视觉锚点] '+anchor);
    assert.ok(request.scene.startsWith('[全局视觉锚点] '+anchor+'\n'));
    assert.ok(request.scene.endsWith(audio?shot.visual:shot.videoPrompt));
    assert.equal(request.visual,shot.visual);
    assert.match(request.instruction,/off-camera props need not be visible/);
    assert.match(request.instruction,/product-only or person-removed image does not prohibit/);
  }
});

test('director projection and browser recompilation preserve the anchor through native submission',()=>{
  const source={...raw(),shots:[{shotPlan:director()}]};
  const plan=validateOriginalPlan(source,brief,'',[],4),edited=compileEditedStoryboard(plan);
  const saved=validateOriginalPlan(compileSavedStoryboard(edited),brief,'',[],4);
  const request=JSON.parse(originalShotPrompt(saved.shots[0],brief,false,nativeAudioDirection(saved,undefined,COMPILED_ORIGINAL_EXECUTION_POLICY)));
  assert.equal(request.globalVisualAnchor,'[全局视觉锚点] '+anchor);
  assert.equal(request.directorPlan.setting,anchor);
  assert.equal(request.executionMappingSha256,compileDirectorShotPlan(director(),brief.facts).hash);
  assert.ok(request.scene.endsWith(saved.shots[0].visual));
  assert.equal(request.audio.spokenScript,'圆领条纹');
});

test('legacy scripts and video requests without anchors gain no new execution fields or directives',()=>{
  const source=raw();delete source.globalVisualAnchor;
  const plan=validateOriginalPlan(source,brief,'',[],9),shot=plan.shots[0];
  assert.equal(Object.hasOwn(plan,'globalVisualAnchor'),false);
  assert.equal(Object.hasOwn(shot,'globalVisualAnchor'),false);
  const request=JSON.parse(originalShotPrompt(shot,brief,false));
  assert.equal(Object.keys(request)[0],'instruction');
  assert.equal(request.scene,shot.videoPrompt);
  assert.ok(request.instruction.startsWith('Create a NEW product advertising shot. '));
  assert.equal(Object.hasOwn(request,'globalVisualAnchor'),false);
});

test('invalid optional anchor metadata fails clearly rather than becoming model instructions',()=>{
  for(const globalVisualAnchor of [null,{},'',42,'字'.repeat(801)])assert.throws(()=>validateOriginalPlan({...raw(),globalVisualAnchor},brief),{code:'ORIGINAL_PLAN_INVALID'});
});

test('audit receives the shared atmosphere policy and approves staged people without scene fact IDs',async()=>{
  const plan=validateOriginalPlan(raw(),brief,'',[],9);plan.shots.forEach(shot=>{shot.factIds=[];shot.sellingPoint='';});
  let calls=0;
  const result=await auditFissionFacts(fixture(request=>{
    calls++;const policy=String(request.parameters.systemPrompt);
    assert.ok(policy.includes(marketingClaimPolicy));
    assert.ok(policy.includes(originalVisualAnchorPolicy));
    assert.match(policy,/无需商品资料或参考图逐项证明/);
    assert.match(policy,/不为缺少场景依据提醒或拒绝/);
    assert.match(policy,/场景包装不豁免商品事实审核/);
    assert.equal(JSON.parse(String(request.parameters.userPrompt)).plan.globalVisualAnchor,anchor);
    return {approved:true,issues:[],warnings:[]};
  }),input,brief,plan,[],evidence);
  assert.equal(calls,1);assert.deepEqual(result,plan);assert.equal(result.claimWarnings,undefined);
  assert.equal(factAuditVersion,7);
});

test('atmosphere does not turn objective price, guaranteed efficacy or user bans into warnings',async()=>{
  for(const claim of ['暖光下展示，仅售9.9元','疲惫的打工人穿上后保证瘦十斤','全片禁止人物但安排模特上身']){
    const plan=validateOriginalPlan(raw(),brief,'',[],9);plan.shots[0].voiceover=claim;
    await assert.rejects(()=>auditFissionFacts(fixture(()=>({approved:false,issues:[claim+'违反已确认资料或用户禁令']})),input,brief,plan,[],evidence),{code:'FISSION_FACT_CHECK_FAILED'});
    assert.equal(plan.shots[0].voiceover,claim);
  }
});

test('creative screening and actual storyboard generation both receive atmosphere and staging rules',async()=>{
  const tasks:string[]=[];
  const result=await generateOriginalPlans(fixture(request=>{
    tasks.push(request.taskType);const policy=String(request.parameters.systemPrompt);
    assert.ok(policy.includes(marketingClaimPolicy));assert.ok(policy.includes(originalVisualAnchorPolicy));
    if(request.taskType==='creative-screening')return {concepts:[0,1,2].map(index=>({angle:'场景'+index,hook:'展示领口'+index,demonstration:'手部展示'+index,payoff:'条纹细节'+index,factIds:[1],scores:{hook:4,evidence:4,naturalness:4,feasibility:4,distinctness:4}}))};
    const source = raw(), production = originalProductionExample(source.shots, brief);
    production.creativeBible.globalVisualAnchor = anchor;
    return { ...source, ...production };
  }),input,1,[],undefined,undefined,async candidate=>validateOriginalPlan(candidate,brief,'',[],9));
  assert.deepEqual(tasks,['creative-screening','storyboard']);
  assert.equal(result.outputReferences?.structured.globalVisualAnchor,anchor);
});
