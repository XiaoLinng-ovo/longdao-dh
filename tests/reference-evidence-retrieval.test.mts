import assert from 'node:assert/strict';
import { test } from 'node:test';
import { referenceCreativeContext } from '../apps/server/src/infrastructure/reference-context.ts';
import { retrieveReferenceEvidence } from '../apps/server/src/infrastructure/reference-evidence-retrieval.ts';
import { assessReferenceQuality } from '../apps/server/src/infrastructure/reference-quality.ts';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';
import {planReferenceVisuals} from '../apps/server/src/infrastructure/reference-visual-policy.ts';

function evidence(){
  const windows=Array.from({length:20},(_,i)=>({start:i*30,end:(i+1)*30}));
  const shots=Array.from({length:160},(_,i)=>({visual:'观察'+i+'：'+(i===154?'防漏演示':i===159?'片尾收束':'商品展示')+'可观察细节'.repeat(180),camera:'相邻帧变化但完整运镜未知',action:'手转动杯子',analysis:'观察到的动作只在采样附近成立',sourceStartSeconds:i*3.75,sourceEndSeconds:(i+1)*3.75,apiKey:'SECRET_SENTINEL'}));
  const creativeMethod={hookPattern:'提问后展示',pacing:'逐段论证',demonstration:'商品实物',conversion:'了解规格',reusableTechniques:['真实演示'],avoidCopying:['原片商品承诺']};
  return {durationSeconds:600,analysisBasis:'video-frames',videoId:'video',inputAssetId:'asset',frames:[{dataUrl:'DATA_SENTINEL'}],audioAnalyzed:true,
    transcript:{text:'开头是原句 片尾仍是原句',segments:[{start:0,end:3,text:'开头是原句'},{start:597,end:600,text:'片尾仍是原句'}]},
    sourceClaims:[{index:1,start:597,end:600,text:'片尾仍是原句',status:'unverified',apiKey:'SECRET_SENTINEL'}],referenceCoverage:{mode:'audio-visual',omittedSegments:0},
    referenceAnalysis:{status:'available',basis:'reference'},shotMatches:shots,
    referenceUnderstanding:{shots,visualCoverage:{version:2,windows},narrativeUnderstanding:{version:1,summary:'全片原句与展示的承接',stages:windows.map((w,i)=>({...w,title:'阶段'+i,description:'该阶段关联原始证据，未观察部分未知',evidenceRefs:['window-'+(i+1)]})),creativeMethod,limitations:['静帧不是连续观测']},providerSecret:'SECRET_SENTINEL'}};
}
test('dense 600 second context retains full indices and both ends, retrieving details from every window',()=>{
  const value=evidence(),context=referenceCreativeContext(value,'防漏演示');
  assert.equal(context.mode,'hierarchical-evidence-retrieval');assert.equal(context.truncated,false);
  assert.equal(context.sourceIndex.length,160);assert.equal(context.sourceIndex.at(-1).end,600);
  assert.equal(context.windowSelections.length,20);assert.ok(context.windowSelections.every(selection=>context.shots.some(shot=>shot.id===selection.shotId)));
  assert.ok(context.shots.some(shot=>shot.id==='shot-155'),'Late relevant demonstration is retrieved rather than taking only the head');
  assert.ok(context.shots.some(shot=>shot.id==='shot-1'));assert.ok(context.shots.some(shot=>shot.id==='shot-160'));
  assert.equal(context.transcript.text,'开头是原句 片尾仍是原句');assert.equal(context.segments.at(-1).end,600);assert.equal(context.sourceClaims[0].status,'unverified');
  assert.equal(context.retrieval.sourceShotCount,160);assert.ok(context.retrieval.unselectedShotCount>0);assert.ok(context.shots.some(shot=>shot.excerptedFields.includes('visual')));
  assert.ok(JSON.stringify(context).length<98000);assert.ok(!JSON.stringify(context).includes('SECRET_SENTINEL'));assert.ok(!JSON.stringify(context).includes('DATA_SENTINEL'));
  assert.equal(assessReferenceQuality(value).status,'passed');assert.equal(value.shotMatches.length,160);assert.ok(value.shotMatches[0].visual.length>400);
});
test('dense retrieval retains bounded style analysis rather than losing costume and setting',()=>{
  const value=evidence();
  Object.assign(value.referenceUnderstanding,{scene:'古装室内场景',person:'红金服饰人物',mood:'轻喜剧'});
  const context=referenceCreativeContext(value,'防漏演示');
  assert.equal(context.mode,'hierarchical-evidence-retrieval');
  assert.equal(context.understanding.scene,'古装室内场景');
  assert.equal(context.understanding.person,'红金服饰人物');
  assert.equal(context.understanding.mood,'轻喜剧');
});
test('creative prompt uses target facts for retrieval and preserves the source/product boundary',()=>{
  const value=evidence();
  const user=JSON.parse(originalPrompt('storyboard',{sourceEvidence:value,creativeMethod:value.referenceUnderstanding.narrativeUnderstanding.creativeMethod,productBrief:{name:'杯子',facts:['防漏演示'],appearance:'白色杯子',prohibitedClaims:'',imageAssetIds:[]},durationSeconds:5}).userPrompt);
  assert.equal(user.referenceContext.mode,'hierarchical-evidence-retrieval');assert.ok(user.referenceContext.retrieval.queryTerms.includes('防漏'));
  assert.deepEqual(user.product.facts,[{id:1,fact:'防漏演示'}]);assert.equal(user.referenceContext.sourceClaims[0].status,'unverified');
});
test('dense source retrieval preserves uncertain observation states and rejects corrupted proof',()=>{
  const value:any=evidence();
  value.frames=planReferenceVisuals(600).flatMap(window=>window.timestamps.map(timestampSeconds=>({timestampSeconds,assetId:'fixture'})));
  value.referenceUnderstanding.visualCoverage.observationVersion=1;
  value.referenceUnderstanding.visualObservationEvidence={version:1,frameIdentity:'decoded-rgb-64x64-sha256',continuousMotionObserved:false,frames:value.frames.map(frame=>({timestampSeconds:frame.timestampSeconds,imageSha256:'a'.repeat(64)}))};
  for(const shot of value.shotMatches)shot.visualObservations=Object.fromEntries(['camera','action','performance','observedSubtitle'].map(dimension=>[dimension,{status:'uncertain',description:'Cannot infer unsampled motion',evidenceTimestamps:[],apiKey:'SECRET_SENTINEL'}]));
  const context:any=referenceCreativeContext(value,'防漏演示');assert.equal(context.mode,'hierarchical-evidence-retrieval');
  assert.equal(context.shots.at(-1).visualObservations.action.status,'uncertain');assert.deepEqual(context.shots[0].visualObservations.camera.evidenceTimestamps,[]);
  assert.ok(!JSON.stringify(context).includes('SECRET_SENTINEL'));
  value.shotMatches[0].visualObservations.action={status:'sample-supported',description:'Invented proof',evidenceTimestamps:[999]};
  assert.equal(retrieveReferenceEvidence(value),null);assert.equal(referenceCreativeContext(value).truncated,true);
});
test('incomplete global structure, oversized source, or secret-shaped metadata cannot be laundered into valid context',()=>{
  const missing=evidence();missing.referenceUnderstanding.visualCoverage.windows.pop();assert.equal(retrieveReferenceEvidence(missing),null);assert.equal(referenceCreativeContext(missing).truncated,true);
  const bad=evidence();bad.referenceUnderstanding.narrativeUnderstanding.stages[19].evidenceRefs=['window-999'];assert.equal(retrieveReferenceEvidence(bad),null);
  const huge=evidence();huge.transcript.segments=[{start:0,end:600,text:'x'.repeat(50000)}];huge.transcript.text=huge.transcript.segments[0].text;assert.equal(retrieveReferenceEvidence(huge),null);
  const injection=evidence();injection.sourceClaims[0].index={apiKey:'SECRET_SENTINEL'};assert.equal(retrieveReferenceEvidence(injection),null);
  const gap=evidence();gap.shotMatches=gap.shotMatches.slice(8);assert.equal(retrieveReferenceEvidence(gap),null);
});
