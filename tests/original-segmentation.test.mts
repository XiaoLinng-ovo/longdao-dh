import assert from 'node:assert/strict';
import { test } from 'node:test';
import { originalShotDurations, planOriginalSegments, validateOriginalTargetSeconds } from '../apps/server/src/infrastructure/original-segmentation.ts';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';

test('variable segment proposals are exact, contiguous and model-aware for every supported target', () => {
  for (const model of ['seedance-2.0','seedance-2.5','minimax-h3','minimax-h3-max','sora-2','gateway/custom']) {
    const allowed = originalShotDurations(model);
    const reachable = [true];
    for(let total=1;total<=180;total++) reachable[total]=allowed.some(seconds=>seconds<=total&&reachable[total-seconds]);
    for(let target=4;target<=180;target++) {
      if(!reachable[target]) { assert.throws(()=>planOriginalSegments(target,model), /无法按原始时长组合/); continue; }
      const plan=planOriginalSegments(target,model);
      assert.equal(plan.targetDurationSeconds,target);
      assert.ok(plan.segments.length<=45);
      let cursor=0;
      for(const [index,segment] of plan.segments.entries()) {
        assert.equal(segment.index,index+1);
        assert.equal(segment.startSeconds,cursor);
        assert.ok(allowed.includes(segment.durationSeconds));
        assert.ok(segment.durationSeconds<=Math.max(...allowed));
        cursor+=segment.durationSeconds;
        assert.equal(segment.endSeconds,cursor);
      }
      assert.equal(cursor,target);
      assert.equal(plan.mode,plan.segments.length===1?'single':'segmented');
      if(target===8 && model==='gateway/custom') assert.deepEqual(plan.segments.map(segment=>segment.durationSeconds),[8]);
    }
  }
});

test('fast-cut proposals respect model minimums without unsupported tiny remainders', () => {
  const durations=(target:number)=>planOriginalSegments(target,'seedance-2.0').segments.map(segment=>segment.durationSeconds);
  assert.deepEqual(durations(4),[4]);
  assert.deepEqual(durations(12),[12]);
  assert.deepEqual(durations(13),[13]);
  assert.deepEqual(durations(15),[15]);
  assert.deepEqual(durations(30),[15,15]);
  for(const value of [undefined,null,'30',0,3,181,4.5,NaN,Infinity]) assert.throws(()=>validateOriginalTargetSeconds(value), /4 至 180/);
});

test('creative prompt includes the whole exact proposal, without promising endpoint-frame continuity', () => {
  const prompt=originalPrompt('storyboard',{
    productBrief:{name:'Cup',facts:['500ml'],appearance:'White cup',prohibitedClaims:'',imageAssetIds:[]},
    creativeMethod:{hookPattern:'Question',pacing:'Quick',demonstration:'Close-up',conversion:'Details',reusableTechniques:['Question'],avoidCopying:['New scene']},
    durationSeconds:30,videoGenerationModel:'seedance-2.0',
  });
  const value=JSON.parse(prompt.userPrompt);
  assert.equal(value.videoGeneration.segmentation.firstLastFramesEnabled,false);
  assert.equal(value.videoGeneration.segmentation.transitionMode,'cut');
  assert.equal(value.videoGeneration.segmentation.mayAdjustAtSemanticBoundaries,true);
  assert.deepEqual(value.requiredOutput.shots.map((shot:{durationSeconds:number})=>shot.durationSeconds),[15,15]);
  assert.equal(value.requiredOutput.shots.reduce((total:number,shot:{durationSeconds:number})=>total+shot.durationSeconds,0),30);
});
