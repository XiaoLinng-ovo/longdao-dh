import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planNarrativeFusion,validateReferenceNarrative } from '../apps/server/src/infrastructure/reference-narrative.ts';
import { referenceCreativeContext } from '../apps/server/src/infrastructure/reference-context.ts';
const scopes=[{id:'window-1',start:0,end:30},{id:'window-2',start:30,end:60}];
const sample=()=>({version:1,summary:'提问引出演示，再用对照解释并行动引导',stages:[{title:'提问演示',description:'实物回应问题，采样外动作未知',start:0,end:30,evidenceRefs:['window-1']},
  {title:'对照与引导',description:'对照承接前段，结尾引导了解规格',start:30,end:60,evidenceRefs:['window-2']}],
  creativeMethod:{hookPattern:'提问',pacing:'问题到证明',demonstration:'实物',conversion:'了解规格',reusableTechniques:['对照'],avoidCopying:['原话']},limitations:['静帧不证明完整运镜']});
test('narrative fusion is bounded to at most six calls for a 600 second reference',()=>{
  assert.equal(planNarrativeFusion(scopes).maximumCalls,1);
  const long=Array.from({length:20},(_,i)=>({id:'window-'+(i+1),start:i*30,end:(i+1)*30}));
  assert.equal(planNarrativeFusion(long).groups.length,5);assert.equal(planNarrativeFusion(long).maximumCalls,6);
  assert.throws(()=>planNarrativeFusion([]));
});
test('narrative needs complete ordered coverage and real overlapping evidence without truncation',()=>{
  assert.equal(validateReferenceNarrative(sample(),scopes).stages.length,2);
  for(const mutate of [v=>v.stages.pop(),v=>v.stages[1].evidenceRefs=['invented'],v=>v.stages[1].evidenceRefs=['window-1'],
    v=>v.stages[1].start=32,v=>v.stages.reverse(),v=>v.summary='x'.repeat(2401),v=>v.limitations=[]]) {
    const value=sample();mutate(value);assert.throws(()=>validateReferenceNarrative(value,scopes),{code:'REFERENCE_FUSION_INVALID'});
  }
});
test('creative context carries narrative evidence but never arbitrary provider fields',()=>{
  const context=referenceCreativeContext({referenceUnderstanding:{narrativeUnderstanding:{...sample(),apiKey:'secret'}}});
  assert.equal(context?.truncated,false);assert.ok(JSON.stringify(context).includes('window-2'));assert.ok(!JSON.stringify(context).includes('secret'));
});
