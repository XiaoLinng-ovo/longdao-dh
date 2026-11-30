import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planReferenceVisuals } from '../apps/server/src/infrastructure/reference-visual-policy.ts';
import { validateVisualWindow } from '../apps/server/src/modules/reference-visual-runtime.ts';
import {validateReferenceFrameSampling} from '../apps/server/src/infrastructure/video-frames.ts';

test('resampled-frame receipts bind the original bytes and never claim generated intermediate motion',()=>{
  const sha='a'.repeat(64),receipt={method:'presentation-resample-8fps',sampleRate:8,sourceSha256:sha,maxTemporalErrorSeconds:.25,holdsRepeatedFrames:true};
  assert.deepEqual(validateReferenceFrameSampling(receipt,sha),receipt);
  for(const field of [{sourceSha256:'b'.repeat(64)},{holdsRepeatedFrames:false},{maxTemporalErrorSeconds:0},{sampleRate:24}])
    assert.throws(()=>validateReferenceFrameSampling({...receipt,...field},sha));
  assert.throws(()=>validateReferenceFrameSampling(receipt,'invalid'));
  for(const invalid of [null,false,0,'',{}])assert.throws(()=>validateReferenceFrameSampling(invalid,sha));
});

test('visual sampling covers every window including the last short remainder without claiming continuous motion',()=>{
  for(const duration of [.125,1,3,29.9,30,30.001,95.333,600]) {
    const windows=planReferenceVisuals(duration);
    assert.equal(windows[0].start,0);assert.equal(windows.at(-1)!.end,duration);
    assert.ok(windows.length<=20);
    for(const [i,window] of windows.entries()) {
      if(i)assert.equal(window.start,windows[i-1].end);
      assert.ok(window.timestamps.length>=1&&window.timestamps.length<=9);
      for(const time of window.timestamps)assert.ok(time>=window.start&&time<window.end);
    }
  }
  assert.equal(planReferenceVisuals(600).flatMap(w=>w.timestamps).length,180);
  assert.throws(()=>planReferenceVisuals(600.001));
});

const method={hookPattern:'对比开头',pacing:'先展示再说明',demonstration:'实物细节',conversion:'按需了解'};
test('window validation rejects partial results, gaps, foreign timestamps and unsupported certainty',()=>{
  const valid={creativeMethod:method,shots:[{visual:'采样可见商品',sourceStartSeconds:30,sourceEndSeconds:60}]};
  assert.equal((validateVisualWindow(valid,30,60).shots as any[]).length,1);
  for(const shots of [[],[{visual:'x',sourceStartSeconds:31,sourceEndSeconds:60}],
    [{visual:'x',sourceStartSeconds:30,sourceEndSeconds:59}],
    [{visual:'x',sourceStartSeconds:0,sourceEndSeconds:60}]])assert.throws(()=>validateVisualWindow({...valid,shots},30,60));
  assert.throws(()=>validateVisualWindow({shots:valid.shots},30,60));
});
