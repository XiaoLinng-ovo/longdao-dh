import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { surveyReferenceScenes,planAdaptiveReferenceVisuals,validateSceneBoundaries } from '../apps/server/src/infrastructure/reference-scene-survey.ts';
import { planReferenceVisuals } from '../apps/server/src/infrastructure/reference-visual-policy.ts';
import { extractVideoFrames } from '../apps/server/src/infrastructure/video-frames.ts';
import { normalizeReferenceGuidance } from '../apps/server/src/infrastructure/reference-guidance.ts';

test('adaptive samples keep all windows and actual tail while selecting both sides of strongest scene changes',()=>{
  const cuts=[{time:6,score:80},{time:14,score:40},{time:22,score:60},{time:45,score:70},{time:599,score:90}];
  const windows=planAdaptiveReferenceVisuals(600,cuts);assert.equal(windows.length,20);assert.equal(windows[0].timestamps.length,9);
  assert.ok(windows[0].timestamps.includes(5.8));assert.ok(windows[0].timestamps.includes(6.2));assert.ok(windows.at(-1).timestamps.at(-1)>599);
  assert.ok(windows.every(window=>window.timestamps.length<=9&&window.timestamps.every((time,index,times)=>time>=window.start&&time<window.end&&(!index||time>times[index-1]))));
  assert.deepEqual(planAdaptiveReferenceVisuals(600,[]),planReferenceVisuals(600));
  assert.ok(planAdaptiveReferenceVisuals(1,[{time:.5,score:20}])[0].timestamps.every(time=>time<1));
});
test('scene evidence rejects unordered, out-of-source, nonfinite or over-budget boundaries',()=>{
  for(const input of [[{time:4,score:30},{time:3,score:40}],[{time:10,score:50}],[{time:1,score:101}],[{time:NaN,score:20}],Array(2401).fill({time:1,score:20})])assert.throws(()=>validateSceneBoundaries(input,10));
});
test('adaptive full-film normalization preserves more than fifty observations through the tail',()=>{
  const shots=Array.from({length:80},(_,index)=>({visual:'观察'+index,sourceStartSeconds:index*7.5,sourceEndSeconds:(index+1)*7.5}));
  const normalized=normalizeReferenceGuidance({shots,visualCoverage:{version:2}},600);
  assert.equal(normalized.shots.length,80);assert.equal(normalized.shots.at(-1).sourceEndSeconds,600);
});
test('real local scene scan reaches the end and detects a known cut without a model call',{timeout:30000},async()=>{
  const directory=await mkdtemp(join(tmpdir(),'scene-survey-'));
  try{
    const bytes=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=red:s=160x90:r=24:d=6','-f','lavfi','-i','color=c=blue:s=160x90:r=24:d=2',
      '-filter_complex_threads','1','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]','-c:v','libx264','-threads','1','-preset','ultrafast','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:15000,maxBuffer:2*1024*1024});
    const path=join(directory,'source.mp4');await writeFile(path,bytes);
    const survey=await surveyReferenceScenes(path,8);assert.ok(survey.processedSeconds>=7.75);assert.ok(survey.boundaries.some(cut=>Math.abs(cut.time-6)<.3));
    const samples=planAdaptiveReferenceVisuals(8,survey.boundaries)[0].timestamps;assert.ok(samples.some(time=>time>5.5&&time<6));assert.ok(samples.some(time=>time>6&&time<6.5));
    const decoded=await extractVideoFrames(bytes,true,true,2);assert.equal(decoded.sceneSurvey.version,2);assert.equal(decoded.frames.length,9);
    assert.deepEqual(decoded.frames.map(frame=>frame.timestampSeconds),samples);assert.notDeepEqual(samples,planReferenceVisuals(8)[0].timestamps);
    await assert.rejects(()=>surveyReferenceScenes(path,10),/未到达片尾/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
