import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recreationOptions, recreationOptionsKey, recreationOutputSize, recreationSourceSize, defaultRecreationOptions, assertRecreationOptionBinding } from '../apps/server/src/infrastructure/recreation-options.ts';
import { recreationSnapshot, assertRecreationSnapshot } from '../apps/server/src/infrastructure/recreation-policy.ts';
import { remixSubtitles } from '../apps/server/src/infrastructure/source-remix.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
const options=defaultRecreationOptions({durationSeconds:5,size:'720x1280'});
test('English script budgets use words while legacy Chinese budgets stay unchanged',()=>{
  const brief={name:'Cup',facts:['500ml'],appearance:'White cup',prohibitedClaims:'',imageAssetIds:[]};
  const plan=(voiceover:string)=>({title:'Desk cup',creativeConcept:'Morning desk',adaptationNotes:'New scene',shots:[{durationSeconds:5,visual:'白杯放在办公桌上',videoPrompt:'固定镜头侧光白杯',voiceover,sellingPoint:'500ml',factIds:[1]}]});
  const english={...options,language:'en-US',voiceover:false};
  const text='This cup holds five hundred millilitres.';
  assert.ok(validateOriginalPlan(plan(text),brief,'',[],5,english));
  assert.throws(()=>validateOriginalPlan(plan(text),brief,'',[],5));
  assert.throws(()=>validateOriginalPlan(plan(Array(16).fill('cup').join(' ')),brief,'',[],5,english));
  assert.throws(()=>validateOriginalPlan(plan('a'.repeat(91)),brief,'',[],5,english));
  assert.ok(validateOriginalPlan(plan('一'.repeat(30)),brief,'',[],5));
  assert.throws(()=>validateOriginalPlan(plan('一'.repeat(31)),brief,'',[],5));
});
test('generation settings are strict, canonical and validate language and authorized brand binding',()=>{
  assert.deepEqual(recreationOptions(options),options);
  assert.equal(recreationOptionsKey(Object.fromEntries(Object.entries(options).reverse())),recreationOptionsKey(options));
  for(const invalid of [null,[],{...options,version:2},{...options,durationSeconds:'5'},{...options,durationSeconds:3},{...options,durationSeconds:181},{...options,durationSeconds:4.5},{...options,aspectRatio:'2:1'},{...options,resolution:'4k'},{...options,targetPlatform:'other'},{...options,language:'fr-FR'},{...options,language:'en-US'},{...options,soundEffects:1},{...options,prompt:'inject'},{...options,preserveBrand:true},{...options,brandAssetId:'x'}])assert.throws(()=>recreationOptions(invalid));
  assert.equal(recreationOptions({...options,voiceover:false,language:'en-US'}).voiceover,false);
  assert.equal(recreationOptions({...options,preserveBrand:true,brandAssetId:'10000000-0000-4000-8000-000000000001'}).preserveBrand,true);
  assert.equal(recreationOptionsKey(undefined),'legacy');
  for(const timingMode of ['preserve-native','strict'])assert.equal(recreationOptions({...options,timingMode}).timingMode,timingMode);
  for(const timingMode of ['auto',null,true])assert.throws(()=>recreationOptions({...options,timingMode}));
  assert.notEqual(recreationOptionsKey({...options,timingMode:'strict'}),recreationOptionsKey(options));
});
test('all five export ratios have even dimensions, correct short side and provider orientation',()=>{
  const sizes={'9:16':['480x854','720x1280','1080x1920'],'16:9':['854x480','1280x720','1920x1080'],'1:1':['480x480','720x720','1080x1080'],'3:4':['480x640','720x960','1080x1440'],'4:3':['640x480','960x720','1440x1080']};
  for(const [ratio,expected]of Object.entries(sizes))for(const [i,resolution]of ['480p','720p','1080p'].entries()){
    const value=recreationOptions({...options,aspectRatio:ratio,resolution});
    assert.equal(recreationOutputSize(value),expected[i]);
    assert.equal(recreationSourceSize(value),['16:9','4:3'].includes(ratio)?'1280x720':'720x1280');
  }
});
test('snapshot binds all task settings and brand content while preserving legacy snapshots',()=>{
  const current={count:1,recreationPolicy:{version:1,variants:['scene']},durationSeconds:5,size:'720x1280',transitionMode:'cut',recreationOptions:options};
  const saved={...current,generationSnapshot:JSON.parse(JSON.stringify(recreationSnapshot(current)))};
  assert.ok(assertRecreationSnapshot(saved));
  for(const change of [{durationSeconds:10},{aspectRatio:'1:1'},{resolution:'480p'},{resolution:'1080p'},{targetPlatform:'douyin'},{voiceover:false},{soundEffects:true},{transitionMode:'tail-reference'},{timingMode:'strict'}])assert.throws(()=>assertRecreationSnapshot({...saved,recreationOptions:{...options,...change}}));
  assert.throws(()=>assertRecreationOptionBinding({...current,size:'1280x720'}));
  const branded={...current,recreationOptions:{...options,preserveBrand:true,brandAssetId:'10000000-0000-4000-8000-000000000001'},brandFingerprint:'a'.repeat(64)};
  assert.throws(()=>assertRecreationOptionBinding({...branded,brandFingerprint:undefined}));
  assert.throws(()=>assertRecreationSnapshot({...branded,generationSnapshot:recreationSnapshot(branded),brandFingerprint:'b'.repeat(64)}));
  assert.equal(assertRecreationSnapshot({durationSeconds:5}),undefined);
});
test('subtitles preserve legacy style, cover all CJK chunks and adapt platform safe zones',()=>{
  const timeline=[{voiceover:'一'.repeat(60),outputStartSeconds:0,outputEndSeconds:6}];
  const legacy=remixSubtitles(timeline);
  assert.ok(legacy.includes('PlayResX: 720') && legacy.includes('PlayResY: 1280'));
  assert.equal(legacy.split('Dialogue:').length-1,3);
  assert.ok(legacy.includes('0:00:04.00,0:00:06.00'));
  const square=remixSubtitles([{...timeline[0],voiceover:'Every morning I put this cup on my desk to keep water close by.'}],{width:1080,height:1080,shortVideo:true});
  assert.ok(square.includes('PlayResX: 1080') && square.includes('PlayResY: 1080'));
  assert.ok(square.includes('Microsoft YaHei,63,'));
  assert.ok(square.includes(',72,72,194,1'));
  assert.ok(square.includes('Every morning I put this cup'));
  assert.ok(!square.includes('Eve\Nry'));
  assert.ok(remixSubtitles(timeline,{width:720,height:720,shortVideo:false}).includes(',48,48,86,1'));
});
test('actual script provider receives selected platform, ratio, language and muted constraints',async()=>{
  let calls=0;
  const selected={...options,aspectRatio:'1:1',language:'en-US',voiceover:false,targetPlatform:'tiktok'};
  const provider={generate:async(input:any)=>{calls++;const data=JSON.parse(input.parameters.userPrompt);assert.deepEqual(data.deliverySettings,{durationSeconds:5,aspectRatio:'1:1',targetPlatform:'tiktok',language:'en-US',voiceover:false});assert.match(data.deliveryInstruction,/关闭配音/);assert.match(data.deliveryInstruction,/不得绘制或猜测商标/);const example=JSON.parse(originalPrompt('storyboard',input.parameters).userPrompt).requiredOutput;delete example.adaptation;example.shots.forEach((shot:any)=>{shot.voiceover='';});return {status:'succeeded' as const,outputReferences:{structured:example}};}};
  await generateOriginalPlans(provider as any,{taskType:'storyboard',parameters:{recreationOptions:selected,durationSeconds:5,creativeMethod:{hookPattern:'Question',pacing:'Fast',demonstration:'Details',conversion:'Specifications',reusableTechniques:['Close ups'],avoidCopying:['Original creator']},productBrief:{name:'Cup',facts:['500ml'],appearance:'White cup',prohibitedClaims:'',imageAssetIds:[]}}} as any,1);
  assert.equal(calls,1);
});

