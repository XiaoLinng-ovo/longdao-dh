import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import { defaultRecreationOptions } from '../apps/server/src/infrastructure/recreation-options.ts';
const ffmpeg=(args:string[])=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error',...args],{maxBuffer:32*1024*1024,windowsHide:true,timeout:60000});
const defaults=defaultRecreationOptions({durationSeconds:4,size:'720x1280'});
const shot={index:1,durationSeconds:4,visual:'White cup',videoPrompt:'Cup on a desk',voiceover:'Caption without speech',subtitle:'VISIBLE CAPTION',sellingPoint:'500ml',factIds:[1]};
test('real muted export preserves captions, brand pixels, exact clock and local transition audio without a speech service',{timeout:180000},async()=>{
  const clip=ffmpeg(['-f','lavfi','-i','color=c=green:s=64x64:r=24:d=4','-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
  const brand=ffmpeg(['-f','lavfi','-i','color=c=red:s=64x64','-frames:v','1','-f','image2pipe','-vcodec','png','pipe:1']);
  const dir=await mkdtemp(join(tmpdir(),'recreation-export-'));
  try{
    for(const effects of [false,true]){
      let generated=0;
      const options={...defaults,durationSeconds:8,aspectRatio:'1:1' as const,voiceover:false,soundEffects:effects,preserveBrand:true,brandAssetId:'10000000-0000-4000-8000-000000000001'};
      const result=await renderOriginalScenes({shots:[shot,{...shot,index:2}],durationSeconds:8,size:'720x1280',options,brand,generate:async()=>({bytes:clip,providerJobId:'fixture',generatedAssetId:'fixture-'+ ++generated})});
      assert.equal(generated,2);assert.equal(result.width,720);assert.equal(result.height,720);
      assert.equal(result.assemblyIntegrity.frameCount,192);assert.equal(result.audioIntegrity.sampleCount,384000);
      assert.equal(result.voice,'');assert.equal(result.speechModel,'');assert.equal(result.timeline[0].speechTiming.method,'disabled');
      const output=join(dir,effects?'effect.mp4':'silent.mp4');await writeFile(output,result.buffer);
      const pixels=ffmpeg(['-ss','0.5','-i',output,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
      let red=0,white=0;
      for(let y=0;y<720;y++)for(let x=0;x<720;x++){const i=(y*720+x)*3,r=pixels[i],g=pixels[i+1],b=pixels[i+2];if(x>560&&y<120&&r>180&&g<90&&b<90)red++;if(y>500&&r>180&&g>180&&b>180)white++;}
      assert.ok(red>1000,'authorized logo must be visible at top right');assert.ok(white>100,'muted subtitles must remain visible');
      const audio=ffmpeg(['-ss','4','-i',output,'-t','0.25','-map','0:a:0','-f','s16le','-acodec','pcm_s16le','pipe:1']);
      let peak=0;for(let i=0;i<audio.length;i+=2)peak=Math.max(peak,Math.abs(audio.readInt16LE(i)));
      assert.ok(effects?peak>100:peak<2,'sound toggle must change actual transition samples, not metadata only');
    }
    const hd=await renderOriginalScenes({shots:[shot],durationSeconds:4,size:'1280x720',options:{...defaults,aspectRatio:'4:3',resolution:'1080p',voiceover:false},generate:async()=>({bytes:clip,providerJobId:'fixture',generatedAssetId:'fixture'})});
    assert.equal(hd.width,1440);assert.equal(hd.height,1080);assert.equal(hd.assemblyIntegrity.frameCount,96);
    const sd=await renderOriginalScenes({shots:[shot],durationSeconds:4,size:'720x1280',options:{...defaults,resolution:'480p',voiceover:false},generate:async()=>({bytes:clip,providerJobId:'fixture',generatedAssetId:'fixture'})});
    assert.equal(sd.width,480);assert.equal(sd.height,854);assert.equal(sd.assemblyIntegrity.frameCount,96);assert.equal(sd.audioIntegrity.sampleCount,192000);
    const sdPath=join(dir,'480p.mp4');await writeFile(sdPath,sd.buffer);
    const probe=JSON.parse(execFileSync(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',sdPath],{encoding:'utf8',windowsHide:true}));
    assert.deepEqual(probe.streams,[{width:480,height:854}]);
    await assert.rejects(()=>renderOriginalScenes({shots:[shot],durationSeconds:4,size:'720x1280',options:{...defaults,voiceover:false,preserveBrand:true,brandAssetId:'10000000-0000-4000-8000-000000000001'},brand:Buffer.from('invalid'),generate:async()=>{assert.fail('invalid brand must fail before paid generation');}}));
  }finally{await rm(dir,{recursive:true,force:true});}
});

