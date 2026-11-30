import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { analyzeScreeningSamples,screenOutputMedia } from '../apps/server/src/infrastructure/output-media-screening.ts';
const frameBytes=128*72;
const input=(pixels:Buffer,voiceExpected=false,cameraMotionExpected=false)=>({pixels,pcm:Buffer.alloc(5*8000*2),duration:5,voiceExpected,shots:[{index:1,start:0,end:5,cameraMotionExpected}]});
test('static displays are not automatically rejected as frozen video; required camera motion is a review candidate',()=>{
  const pixels=Buffer.alloc(10*frameBytes,100);
  const staticReport=analyzeScreeningSamples(input(pixels));assert.equal(staticReport.status,'passed');assert.ok(staticReport.frozenIntervals.length);
  const motionReport=analyzeScreeningSamples(input(pixels,false,true));assert.equal(motionReport.status,'review-required');assert.deepEqual(motionReport.frozenMotionShots,[1]);
  assert.equal(motionReport.contentVerification,'not-performed');
});
test('nearly black output and digital silence with expected speech fail, without inventing an ASR conclusion',()=>{
  assert.ok(analyzeScreeningSamples(input(Buffer.alloc(10*frameBytes))).failures.includes('OUTPUT_NEARLY_ALL_BLACK'));
  const report=analyzeScreeningSamples(input(Buffer.alloc(10*frameBytes,100),true));assert.ok(report.failures.includes('OUTPUT_SPEECH_AUDIO_SILENT'));
  assert.equal(report.audio?.rmsDbfs,null);assert.equal(report.audio?.digitalSilence,true);
  assert.throws(()=>analyzeScreeningSamples(input(Buffer.alloc(frameBytes-1))));
});
test('real FFmpeg decoding detects moving content, dark failure and audio without paid calls',async()=>{
  const make=(black:boolean)=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i',black?'color=c=black:s=160x90:r=12:d=5':'testsrc2=s=160x90:r=12:d=5',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=8000:duration=5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,maxBuffer:2*1024*1024,timeout:30000});
  const options={durationSeconds:5,width:160,height:90,voiceExpected:true,shots:[{index:1,start:0,end:5,cameraMotionExpected:true}]};
  const moving=await screenOutputMedia({...options,bytes:make(false)});assert.equal(moving.status,'passed');assert.ok(moving.audio?.rmsDbfs!==null);assert.ok(moving.sampledFrames>=10);assert.match(moving.sourceSha256,/^[a-f0-9]{64}$/);
  const black=await screenOutputMedia({...options,bytes:make(true)});assert.equal(black.status,'failed');assert.ok(black.failures.includes('OUTPUT_NEARLY_ALL_BLACK'));
});
