import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assembleOriginalAudio, verifyOriginalAudio, OriginalAudioError } from '../apps/server/src/infrastructure/original-audio-integrity.ts';

test('continuous audio is sample-aligned and encoded only once', {timeout:120000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'longdao-audio-integrity-'));
  const run=(args:string[])=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-y',...args],{cwd:dir,windowsHide:true,timeout:30000,maxBuffer:1024*1024});
  const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
  const source=(name:string,frequency:number,seconds:number)=>run(['-f','lavfi','-i',`sine=frequency=${frequency}:sample_rate=48000:duration=${seconds}`,'-c:a','pcm_s16le','-ac','2','-f','s16le',name]);
  const encode=(pcm:string,output:string,extra:string[]=[])=>run(['-f','s16le','-ar','48000','-ac','2','-i',pcm,...extra,'-c:a','aac',output]);
  const reject=(fn:()=>Promise<unknown>)=>assert.rejects(fn,(error:unknown)=>{assert.ok(error instanceof OriginalAudioError);assert.equal(error.code,'VIDEO_AUDIO_ASSEMBLY_INVALID');return true;});
  try{
    source('first.pcm',440,1);source('second.pcm',880,0.5);
    const segments=[{path:join(dir,'first.pcm'),sampleCount:48000},{path:join(dir,'second.pcm'),sampleCount:24000}];
    const plan=await assembleOriginalAudio({segments,outputPath:join(dir,'all.pcm')});
    await t.test('preserves every PCM sample in order with exact boundary offsets',async()=>{
      const first=await readFile(segments[0].path),second=await readFile(segments[1].path);
      assert.deepEqual(await readFile(join(dir,'all.pcm')),Buffer.concat([first,second]));
      assert.equal(plan.pcmSha256,hash(Buffer.concat([first,second])));
      assert.deepEqual(plan.segments.map(s=>s.startSample),[0,48000]);
      assert.deepEqual(plan.segments.map(s=>s.pcmSha256),[hash(first),hash(second)]);
      encode('all.pcm','all.m4a');
      const report=await verifyOriginalAudio({path:join(dir,'all.m4a'),plan});
      assert.equal(report.sampleCount,72000);assert.equal(report.continuity,'not-assessed');
      assert.ok(report.encoderPaddingSamples>=0&&report.encoderPaddingSamples<1024);
    });
    await t.test('bounds AAC padding once for 45 segments and 180 seconds',async()=>{
      source('four.pcm',440,4);
      const longPlan=await assembleOriginalAudio({segments:Array.from({length:45},()=>({path:join(dir,'four.pcm'),sampleCount:4*48000})),outputPath:join(dir,'long.pcm')});
      encode('long.pcm','long.m4a');
      const report=await verifyOriginalAudio({path:join(dir,'long.m4a'),plan:longPlan});
      assert.equal(report.sampleCount,180*48000);assert.equal(report.segments[44].startSample,176*48000);
      assert.ok(report.encoderPaddingSamples<1024);
    });
    await t.test('rejects historical per-segment AAC concat despite plausible container duration',async()=>{
      encode('four.pcm','four.m4a');
      await writeFile(join(dir,'aac.txt'),Array.from({length:45},()=>"file 'four.m4a'").join('\n'));
      run(['-f','concat','-safe','1','-i','aac.txt','-c','copy','legacy.m4a']);
      const longPlan={...plan,sampleCount:180*48000};
      await reject(()=>verifyOriginalAudio({path:join(dir,'legacy.m4a'),plan:longPlan}));
    });
    await t.test('rejects wrong sample sizes, missing inputs and invalid plans',async()=>{
      await reject(()=>assembleOriginalAudio({segments:[{...segments[0],sampleCount:47999}],outputPath:join(dir,'wrong.pcm')}));
      await reject(()=>assembleOriginalAudio({segments:[{path:join(dir,'missing'),sampleCount:48000}],outputPath:join(dir,'missing.pcm')}));
      await reject(()=>assembleOriginalAudio({segments:[],outputPath:join(dir,'empty.pcm')}));
      await reject(()=>assembleOriginalAudio({segments:Array.from({length:46},()=>segments[0]),outputPath:join(dir,'many.pcm')}));
      await reject(()=>assembleOriginalAudio({segments:[{...segments[0],sampleCount:NaN}],outputPath:join(dir,'nan.pcm')}));
      await reject(()=>assembleOriginalAudio({segments:[{...segments[0],sampleCount:181*48000}],outputPath:join(dir,'oversize.pcm')}));
      await reject(()=>verifyOriginalAudio({path:join(dir,'missing'),plan}));
    });
    await t.test('never overwrites an existing assembly or its inputs',async()=>{
      await reject(()=>assembleOriginalAudio({segments,outputPath:join(dir,'all.pcm')}));
      await reject(()=>assembleOriginalAudio({segments,outputPath:segments[0].path}));
      assert.equal(hash(await readFile(segments[0].path)),plan.segments[0].pcmSha256);
    });
    await t.test('rejects truncated, shifted, missing-track and wrong-rate outputs',async()=>{
      encode('all.pcm','short.m4a',['-t','1']);
      encode('all.pcm','wrong-rate.m4a',['-ar','24000']);
      encode('all.pcm','mono.m4a',['-ac','1']);
      encode('all.pcm','shifted.m4a',['-af','asetpts=PTS+0.2/TB']);
      run(['-f','lavfi','-i','color=s=64x64:r=24:d=1.5','-an','-c:v','libx264','video.mp4']);
      for(const name of ['short.m4a','wrong-rate.m4a','mono.m4a','shifted.m4a','video.mp4'])await reject(()=>verifyOriginalAudio({path:join(dir,name),plan}));
    });
    await t.test('rejects an internal sample gap even with the original container end time',async()=>{
      encode('all.pcm','gap.m4a',['-af',"aselect='not(between(t,0.4,0.5))'"]);
      await assert.rejects(()=>verifyOriginalAudio({path:join(dir,'gap.m4a'),plan}),error=>{
        assert.ok(error instanceof OriginalAudioError);assert.match(error.message,/采样间隙/);return true;
      });
    });
    await t.test('preserves cancellation errors and closes partial output handles',async()=>{
      const cancelled=new Error('cancelled');let progress=0;
      await assert.rejects(()=>assembleOriginalAudio({segments,outputPath:join(dir,'cancel.pcm'),onProgress:async()=>{if(++progress===3)throw cancelled;}}),error=>error===cancelled);
      await rm(join(dir,'cancel.pcm'));
      await assert.rejects(()=>verifyOriginalAudio({path:join(dir,'all.m4a'),plan,onProgress:async()=>{throw cancelled;}}),error=>error===cancelled);
    });
  }finally{await rm(dir,{recursive:true,force:true});}
});
