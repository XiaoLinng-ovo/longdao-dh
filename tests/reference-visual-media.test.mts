import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import {createHash} from 'node:crypto';
import { extractVideoFrames } from '../apps/server/src/infrastructure/video-frames.ts';

test('600 second local video decodes all 20 visual windows including the actual end', {timeout:180000},async()=>{
  const source=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=12:duration=600',
    '-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
    {windowsHide:true,timeout:30000,maxBuffer:8*1024*1024});
  const decoded=await extractVideoFrames(source,true,true);
  assert.equal(decoded.durationSeconds,600);assert.equal(decoded.frames.length,180);
  assert.ok(decoded.frames.at(-1)!.timestampSeconds>599);
  assert.ok(decoded.frames.every(frame=>frame.buffer.length>100&&frame.buffer[0]===255&&frame.buffer[1]===216));
  assert.ok(!decoded.frames[0].buffer.equals(decoded.frames.at(-1)!.buffer),'Moving fixture must not be represented by a repeated image');
  assert.equal(decoded.frameSampling,undefined,'legacy sampling must not silently change policy');
});

for(const [rate,duration] of [['1',4],['1/4',600]] as const){
test('new scene strategy recovers '+rate+'fps local video through its actual presentation tail',{timeout:240000},async()=>{
  const source=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i',
    'testsrc2=size=64x64:rate='+rate+':duration='+duration,'-c:v','libx264','-pix_fmt','yuv420p',
    '-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:30000,maxBuffer:8*1024*1024});
  const decoded=await extractVideoFrames(source,true,true,2,true);
  assert.equal(decoded.durationSeconds,duration);
  assert.ok(decoded.frames.at(-1)!.timestampSeconds>duration-.5);
  assert.ok(decoded.frames.every(frame=>frame.buffer.length>100&&frame.buffer[0]===255&&frame.buffer[1]===216));
  assert.deepEqual(decoded.frameSampling,{method:'presentation-resample-8fps',sampleRate:8,
    sourceSha256:createHash('sha256').update(source).digest('hex'),maxTemporalErrorSeconds:.25,holdsRepeatedFrames:true});
  assert.ok(!decoded.frames[0].buffer.equals(decoded.frames.at(-1)!.buffer),'tail must not be replaced by the initial picture');
  assert.equal(decoded.motionSurvey?.processedSeconds,duration);
  if(rate==='1')await assert.rejects(()=>extractVideoFrames(source,true,true,1));
});
}

test('a longer audio track cannot authorize invented missing video coverage',{timeout:30000},async()=>{
  const source=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i',
    'testsrc2=size=64x64:rate=1:duration=4','-f','lavfi','-i','sine=sample_rate=16000:duration=8',
    '-c:v','libx264','-c:a','aac','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
    {windowsHide:true,timeout:15000,maxBuffer:8*1024*1024});
  await assert.rejects(()=>extractVideoFrames(source,true,true,2,true),/片尾|覆盖完整/);
});
