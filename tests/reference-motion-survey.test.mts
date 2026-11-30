import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {parseReferenceMotionFrames,summarizeReferenceMotion,validateReferenceMotionSurvey,planMotionReferenceVisuals,surveyReferenceMotion} from '../apps/server/src/infrastructure/reference-motion-survey.ts';
import {extractVideoFrames} from '../apps/server/src/infrastructure/video-frames.ts';

const frames=(count:number)=>Array.from({length:count},(_,index)=>({index:index+1,vectors:index?[32,96,160,224].map(x=>({dx:index>=16&&index<24?12:0,dy:0,x,y:96,size:32,contrast:.8,match:1})):[]}));
const sha='a'.repeat(64);
test('motion parser enforces the local VID.STAB v1 grammar and bounded complete frame sequence',()=>{
  assert.equal(parseReferenceMotionFrames('VID.STAB 1\n# fixture\nFrame 1 (List 0 [])\nFrame 2 (List 1 [(LM -2 1 64 64 32 0.8 0.5)])\n')[1].vectors[0].dx,-2);
  for(const text of ['VID.STAB 2\nFrame 1 (List 0 [])','VID.STAB 1\nFrame 2 (List 0 [])','VID.STAB 1\nFrame 1 (List 1 [])','VID.STAB 1\nFrame 1 (List 1 [(LM 999 0 64 64 32 0.8 1)])'])assert.throws(()=>parseReferenceMotionFrames(text));
});
test('motion metrics distinguish tracked zeros from untrackable pixels and suppress scene transitions',()=>{
  const bins=summarizeReferenceMotion(frames(48),6,[]);assert.ok(bins[2].medianDisplacement>.04);assert.equal(bins[0].trackedPairs,7);assert.equal(bins[0].medianDisplacement,0);
  const cuts=summarizeReferenceMotion(frames(48),6,[{time:2.25,score:80}]);assert.ok(cuts[2].transitionPairs>0);assert.ok(cuts[2].trackedPairs<bins[2].trackedPairs);
  const blank=summarizeReferenceMotion(frames(48).map(frame=>({...frame,vectors:[]})),6,[]);assert.equal(blank[0].trackedPairs,0);assert.equal(blank[0].untrackablePairs,7);assert.equal(blank[0].peakAt,null);
});
test('600 second survey binds full scope and plans at most nine motion-guided samples per window',()=>{
  const value={version:1 as const,method:'libvidstab-local-motion-8fps' as const,sampleRate:8 as const,measurementSize:256 as const,sourceSha256:sha,processedSeconds:600,frames:4800,bins:summarizeReferenceMotion(frames(4800),600,[])};
  const survey=validateReferenceMotionSurvey(value,600,sha),windows=planMotionReferenceVisuals(600,[],survey);assert.equal(windows.length,20);assert.ok(windows.every(window=>window.timestamps.length===9));assert.equal(windows.at(-1)!.end,600);assert.ok(windows[0].timestamps.includes(2));
  assert.throws(()=>validateReferenceMotionSurvey({...value,sourceSha256:'b'.repeat(64)},600,sha));assert.throws(()=>validateReferenceMotionSurvey({...value,bins:value.bins.slice(0,-1)},600,sha));assert.throws(()=>validateReferenceMotionSurvey({...value,processedSeconds:599},600,sha));
});
test('real FFmpeg motion measurements cover the source and guide actual extracted images',{timeout:180000},async()=>{
  const directory=await mkdtemp(join(tmpdir(),'motion-fixture-'));
  const generate=(name:string,filter:string)=>{const path=join(directory,name);execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-y','-threads','1','-filter_threads','1','-f','lavfi','-i',filter,'-c:v','libx264','-pix_fmt','yuv420p','-threads','1',path],{windowsHide:true,timeout:30000,maxBuffer:1024*1024});return path;};
  try{
    const moving=generate('moving.mp4','testsrc2=size=256x256:rate=8:duration=3'),bytes=await readFile(moving),sourceSha256=createHash('sha256').update(bytes).digest('hex');
    const survey=await surveyReferenceMotion(moving,3,sourceSha256,[]);assert.equal(survey.frames,24);assert.ok(survey.bins.some(bin=>bin.trackedPairs>0&&bin.p90Displacement>0));
    const extracted=await extractVideoFrames(bytes,true,true,2,true);assert.equal(extracted.motionSurvey?.sourceSha256,sourceSha256);assert.ok(extracted.frames.length<=9);assert.ok(extracted.frames.every(frame=>frame.buffer.length>0));
    const still=generate('still.mp4','color=c=green:size=64x64:rate=8:duration=600'),stillBytes=await readFile(still),stillSha=createHash('sha256').update(stillBytes).digest('hex');
    const long=await surveyReferenceMotion(still,600,stillSha,[]);assert.equal(long.frames,4800);assert.equal(long.bins.length,600);assert.equal(long.bins.at(-1)!.end,600);assert.equal(long.bins.reduce((sum,bin)=>sum+bin.trackedPairs,0),0);assert.equal(long.bins.reduce((sum,bin)=>sum+bin.untrackablePairs,0),4799,'no texture is unknown motion, not proven static camera');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('fractional 22fps source with a small audio/video start offset retains the last sampling tick',{timeout:30000},async()=>{
  const directory=await mkdtemp(join(tmpdir(),'motion-fractional-'));
  try{
    const source=join(directory,'offset.mp4');
    execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-threads','1','-filter_complex_threads','1',
      '-f','lavfi','-i','testsrc2=size=128x128:rate=22:duration=24.181818',
      '-f','lavfi','-i','anullsrc=r=44100:cl=mono:d=24.22',
      '-filter_complex','[0:v]settb=1/11264,setpts=PTS+1014[v]','-map','[v]','-map','1:a',
      '-c:v','libx264','-threads','1','-preset','ultrafast','-pix_fmt','yuv420p','-fps_mode','passthrough',
      '-enc_time_base:v','1/11264','-video_track_timescale','11264','-c:a','aac',source],{windowsHide:true,timeout:15000});
    const probe=JSON.parse(execFileSync(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-show_streams','-show_format','-of','json',source],{encoding:'utf8',windowsHide:true}));
    const duration=Number(probe.format.duration),video=probe.streams.find((s:{codec_type:string})=>s.codec_type==='video');
    assert.ok(Number(video.start_time)>.08&&Number(video.start_time)<.1);
    const bytes=await readFile(source),sha=createHash('sha256').update(bytes).digest('hex');
    const survey=await surveyReferenceMotion(source,duration,sha,[]);
    assert.ok(survey.frames>=Math.floor(duration*8));assert.ok(survey.processedSeconds>=duration-.125);
    assert.equal(survey.bins.at(-1)!.end,duration);
    const windows=planMotionReferenceVisuals(duration,[],survey);assert.equal(windows.at(-1)!.end,duration);
    await assert.rejects(()=>surveyReferenceMotion(source,duration+1,sha,[]));
  }finally{await rm(directory,{recursive:true,force:true});}
});
