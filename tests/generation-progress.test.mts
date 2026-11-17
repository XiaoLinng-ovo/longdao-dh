import assert from 'node:assert/strict';
import { test } from 'node:test';
import { progressPercentage, referenceAnalysisProgress } from '../apps/server/src/workers/generation-progress.ts';

test('progress uses completed units without weighted ranges', () => {
  assert.equal(progressPercentage({kind:'indeterminate',stage:'模型处理中'}),0);
  assert.equal(progressPercentage({kind:'units',stage:'镜头',completed:1,total:4,unit:'个'}),25);
  assert.equal(progressPercentage({kind:'units',stage:'镜头',completed:4,total:4,unit:'个'}),100);
  assert.equal(progressPercentage({kind:'units',stage:'镜头',completed:1,total:4,unit:'个',currentPercent:60}),40);
  assert.throws(()=>progressPercentage({kind:'units',stage:'镜头',completed:1,total:4,unit:'个',currentPercent:140}));
  assert.throws(()=>progressPercentage({kind:'units',stage:'镜头',completed:1,total:0,unit:'个'}));
  assert.throws(()=>progressPercentage({kind:'units',stage:'镜头',completed:5,total:4,unit:'个'}));
  assert.throws(()=>progressPercentage({kind:'units',stage:'镜头',completed:NaN,total:4,unit:'个'}));
});

test('reference progress counts completed checkpoints and reserves result persistence', () => {
  const stages = ['reading','transcribing','proofreading','matching','analyzing','saving'] as const;
  assert.deepEqual(stages.map(stage => progressPercentage(referenceAnalysisProgress(stage,true))),[0,20,40,60,60,80]);
  assert.equal(progressPercentage(referenceAnalysisProgress('analyzing',false)),33);
  assert.equal(progressPercentage(referenceAnalysisProgress('saving',false)),66);
});

