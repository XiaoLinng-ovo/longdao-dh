import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withReferenceAudio,isSilentReferenceWav } from '../apps/server/src/infrastructure/reference-audio.ts';
import { nativeRangeSilent,parseNativeAudioSurvey,validateNativeAudioSurvey,isVerifiedSilentReference } from '../apps/server/src/infrastructure/reference-native-audio.ts';

test('native all-channel statistics distinguish silence, sub-16-bit speech and stereo phase cancellation',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'native-audio-proof-'));
  try{
    for(const [name,filter,silent,monoSilent] of [
      ['zero','anullsrc=r=48000:cl=stereo:d=2',true,true],
      ['quiet','aevalsrc=0.0000001*sin(2*PI*440*t):s=48000:d=2',false,true],
      ['phase','aevalsrc=0.1*sin(2*PI*440*t)|-0.1*sin(2*PI*440*t):s=48000:d=2',false,true],
    ] as const){
      const file=join(directory,name+'.mov');execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i',filter,'-c:a','pcm_f32le',file],{windowsHide:true,timeout:30000});
      const bytes=readFileSync(file);
      await withReferenceAudio(bytes,2,async(slice,_pauses,survey)=>{
        const native=await survey();assert.equal(nativeRangeSilent(native,0,2),silent,name);assert.equal(native.sampleRate,48000);assert.equal(isSilentReferenceWav(await slice(0,2)),monoSilent,name);
        const evidence={audioAnalyzed:true,hasAudioTrack:true,noSpeech:true,noSpeechReason:'verified-digital-silence',durationSeconds:2,audioSourceSha256:native.sourceSha256,audioSilenceEvidence:native};
        assert.equal(isVerifiedSilentReference(evidence),silent,name);assert.equal(isVerifiedSilentReference({...evidence,audioSourceSha256:'0'.repeat(64)}),false);
      });
    }
  }finally{rmSync(directory,{recursive:true,force:true});}
});
test('native silence requires complete ordered source-bound statistics',()=>{
  const sha='a'.repeat(64),valid={version:1,method:'native-all-channel-peak',sourceSha256:sha,durationSeconds:2,sampleRate:48000,channels:2,blocks:[{start:0,end:1,silent:true},{start:1,end:2,silent:false}]};
  const survey=validateNativeAudioSurvey(valid,2,sha);assert.equal(nativeRangeSilent(survey,0,.5),true);assert.equal(nativeRangeSilent(survey,.5,1.5),false);
  for(const patch of [{blocks:[{start:1,end:2,silent:true}]},{blocks:[{start:0,end:1,silent:true}]},{channels:0},{sourceSha256:'different'}])assert.throws(()=>validateNativeAudioSurvey({...valid,...patch},2,sha));
  assert.throws(()=>parseNativeAudioSurvey('frame:0 pts:0 pts_time:0\nlavfi.astats.Overall.Peak_level=-inf\nlavfi.astats.Overall.Number_of_samples=48000\nprogress=end\nout_time_us=1000000',2,48000,2,sha));
});
