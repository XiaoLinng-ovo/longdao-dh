import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {referenceObservationFrames,validateReferenceObservations,validateSavedReferenceObservations,referenceObservationDimensions} from '../apps/server/src/infrastructure/reference-visual-observations.ts';
import {normalizeReferenceGuidance} from '../apps/server/src/infrastructure/reference-guidance.ts';
import {referenceCreativeContext} from '../apps/server/src/infrastructure/reference-context.ts';
import {assessReferenceQuality} from '../apps/server/src/infrastructure/reference-quality.ts';
import {buildGenerationPrompt} from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';
import {validateReferenceEvidence} from '../apps/server/src/modules/fission-reference.ts';

const frames=[{timestampSeconds:0,imageSha256:'a'.repeat(64)},{timestampSeconds:.4,imageSha256:'b'.repeat(64)},{timestampSeconds:1,imageSha256:'a'.repeat(64)}];
const shot=()=>({sourceStartSeconds:0,sourceEndSeconds:2,visual:'Cup on a desk',camera:'untrusted camera assertion',visualObservations:Object.fromEntries(referenceObservationDimensions.map(dimension=>[dimension,
  {status:'sample-supported',description:'Sample comparison only',evidenceTimestamps:dimension==='camera'||dimension==='action'?[0,.4]:[0]}]))});
const method={hookPattern:'Hook',pacing:'Pace',demonstration:'Detail',conversion:'Learn more'};
test('sample-supported action and camera require distinct source images, not repeated held frames',()=>{
  const output=validateReferenceObservations([{...shot(),evidenceTimestamps:[999]}],frames)[0];assert.match(output.camera,/非连续验证/);assert.doesNotMatch(output.camera,/untrusted/);assert.deepEqual(output.evidenceTimestamps,[0,.4]);
  const duplicate=shot();duplicate.visualObservations.camera.evidenceTimestamps=[0,1];assert.throws(()=>validateReferenceObservations([duplicate],frames),{code:'REFERENCE_OBSERVATION_EVIDENCE_INVALID'});
  duplicate.visualObservations.camera.status='uncertain';assert.doesNotThrow(()=>validateReferenceObservations([duplicate],frames));
});
test('foreign, invented, out-of-shot, repeated or missing timestamp references cannot pass',()=>{
  for(const refs of [[],[0],[0,0],[0,.3],[0,2],[0,NaN],['0',.4]]){
    const value:any=shot();value.visualObservations.action.evidenceTimestamps=refs;assert.throws(()=>validateReferenceObservations([value],frames),{code:'REFERENCE_OBSERVATION_EVIDENCE_INVALID'});
  }
  const value:any=shot();value.sourceStartSeconds=.2;assert.throws(()=>validateReferenceObservations([value],frames));
  delete value.visualObservations.camera;assert.throws(()=>validateReferenceObservations([value],frames));
});
test('uncertain and unobserved dimensions remain explicit and never turn into absence proof',()=>{
  const value=shot();value.visualObservations.action={status:'uncertain',description:'Cannot confirm rotation',evidenceTimestamps:[]};
  value.visualObservations.observedSubtitle={status:'not-observed',description:'No readable sampled text',evidenceTimestamps:[]};
  const output=validateReferenceObservations([value],frames)[0];assert.match(output.action,/未确认/);assert.match(output.observedSubtitle,/不代表原片不存在/);
  assert.deepEqual(validateReferenceObservations([output],frames)[0],output,'local checkpoint validation is idempotent');
  const context=referenceCreativeContext({referenceUnderstanding:{shots:[output]},shotMatches:[output]}) as any;
  assert.equal(context.shots[0].visualObservations.action.status,'uncertain');assert.equal(context.shots[0].visualObservations.observedSubtitle.status,'not-observed');
});
test('missing dimensions, model certainty scores, invalid status and overlong output fail closed',()=>{
  for(const change of [(v:any)=>delete v.visualObservations,(v:any)=>delete v.visualObservations.performance,(v:any)=>v.visualObservations.action.status='passed',
    (v:any)=>v.visualObservations.camera.description='',(v:any)=>v.visualObservations.action.description='a'.repeat(801)]){
    const value=shot();change(value);assert.throws(()=>validateReferenceObservations([value],frames));
  }
  assert.throws(()=>validateReferenceObservations([shot()],[frames[0],frames[0]]));
});
test('saved observations bind supplied sample times and cannot claim continuous verification',()=>{
  const understanding={shots:[shot()],visualObservationEvidence:{version:1,frameIdentity:'decoded-rgb-64x64-sha256',frames,continuousMotionObserved:false}};
  assert.equal(validateSavedReferenceObservations(understanding,frames).length,1);
  for(const proof of [{...understanding.visualObservationEvidence,version:2},{...understanding.visualObservationEvidence,continuousMotionObserved:true},
    {...understanding.visualObservationEvidence,frames:frames.slice(1)}])assert.throws(()=>validateSavedReferenceObservations({...understanding,visualObservationEvidence:proof},frames));
  assert.throws(()=>validateSavedReferenceObservations(understanding,[{timestampSeconds:9},...frames.slice(1)]));
});
test('frame identities hash normalized decoded pixels, not image encoding or metadata',async()=>{
  const red=sharp({create:{width:64,height:64,channels:3,background:'red'}}),blue=sharp({create:{width:64,height:64,channels:3,background:'blue'}});
  const png=await red.clone().png().toBuffer(),otherEncoding=await red.clone().png({compressionLevel:0}).withMetadata().toBuffer();
  const result=await referenceObservationFrames([{timestampSeconds:0,dataUrl:'data:image/png;base64,'+png.toString('base64')},{timestampSeconds:1,dataUrl:'data:image/png;base64,'+(await blue.png().toBuffer()).toString('base64')},
    {timestampSeconds:2,dataUrl:'data:image/png;base64,'+otherEncoding.toString('base64')}]);
  assert.notEqual(result[0].imageSha256,result[1].imageSha256);
  assert.notDeepEqual(png,otherEncoding);assert.equal(result[0].imageSha256,result[2].imageSha256,'different file encodings cannot manufacture a second visual observation');
  for(const dataUrl of ['https://fixture.invalid/image.jpg','data:image/jpeg;base64,','data:image/jpeg;base64,@@','data:image/jpeg;base64,YQ=='])await assert.rejects(()=>referenceObservationFrames([{timestampSeconds:0,dataUrl}]));
});
test('motion coverage v3 retains the complete 600-second shot timeline rather than truncating at 50',()=>{
  const shots=Array.from({length:120},(_,i)=>({visual:'Shot '+i,sourceStartSeconds:i*5,sourceEndSeconds:(i+1)*5}));
  const output=normalizeReferenceGuidance({creativeMethod:method,visualCoverage:{version:3},shots},600);
  assert.equal((output.shots as any[]).length,120);assert.equal((output.shots as any[]).at(-1).sourceEndSeconds,600);
  assert.equal((output.referenceAnalysis as any).status,'available');
  const oversized=normalizeReferenceGuidance({creativeMethod:method,visualCoverage:{version:3},shots:Array.from({length:321},()=>shots[0])},600);
  assert.equal((oversized.referenceAnalysis as any).status,'partial');assert.ok((oversized.referenceAnalysis as any).warnings.includes('REFERENCE_SHOT_BUDGET_EXCEEDED'));
  assert.equal((normalizeReferenceGuidance({creativeMethod:method,shots},600).shots as any[]).length,50,'legacy contract stays unchanged');
});
test('reference quality gate rejects corrupted observation proof while preserving legacy evidence contract',()=>{
  const base={durationSeconds:2,videoId:'fixture',inputAssetId:'fixture',analysisBasis:'video-frames',frames,hasAudioTrack:false,audioAnalyzed:true,noSpeech:true,noSpeechReason:'no-audio-track',
    referenceAnalysis:{status:'available',basis:'reference'},shotMatches:[shot()]};
  assert.equal(assessReferenceQuality(base).status,'passed');
  const evidence={...base,referenceUnderstanding:{shots:[shot()],visualCoverage:{observationVersion:1},visualObservationEvidence:{version:1,frameIdentity:'decoded-rgb-64x64-sha256',frames,continuousMotionObserved:false}}};
  assert.equal(assessReferenceQuality(evidence).status,'passed');
  evidence.referenceUnderstanding.visualObservationEvidence.continuousMotionObserved=true;
  assert.ok(assessReferenceQuality(evidence).issues.includes('REFERENCE_OBSERVATION_EVIDENCE_INVALID'));
});
test('new prompts request per-dimension observations without changing historical prompt schema',()=>{
  const input={taskType:'frame-analysis',parameters:{renderMode:'ai-original',analysisEvidence:{analysisBasis:'video-frames',durationSeconds:2},visualFrames:[{timestampSeconds:0,dataUrl:'fixture'}]}};
  const old=buildGenerationPrompt(input),current=buildGenerationPrompt({...input,parameters:{...input.parameters,referenceObservationVersion:1}});
  assert.doesNotMatch(old.userPrompt,/visualObservations/);assert.match(current.userPrompt,/visualObservations/);assert.match(current.systemPrompt,/两张内容不同/);
});
test('new saved task versions cannot lose their observation marker and downgrade to legacy validation',()=>{
  const analysisEvidence={durationSeconds:2,videoId:'fixture',inputAssetId:'fixture',analysisBasis:'video-frames',frames,hasAudioTrack:false,audioAnalyzed:true,noSpeech:true,noSpeechReason:'no-audio-track'};
  const output={creativeMethod:method,shots:[shot()],visualCoverage:{version:3,observationVersion:1},visualObservationEvidence:{version:1,frameIdentity:'decoded-rgb-64x64-sha256',frames,continuousMotionObserved:false}};
  assert.doesNotThrow(()=>validateReferenceEvidence({analysisEvidence,aiStructuredOutput:output,referenceObservationVersion:1}));
  const stripped={creativeMethod:method,shots:[shot()],visualCoverage:{version:3}};
  assert.throws(()=>validateReferenceEvidence({analysisEvidence,aiStructuredOutput:stripped,referenceObservationVersion:1}),{code:'REFERENCE_OBSERVATION_EVIDENCE_INVALID'});
  assert.doesNotThrow(()=>validateReferenceEvidence({analysisEvidence,aiStructuredOutput:stripped}));
});
