import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { originalClipSeconds, validateOriginalPlan, type OriginalShot } from '../apps/server/src/infrastructure/original-plan.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import { planOriginalSegments } from '../apps/server/src/infrastructure/original-segmentation.ts';
import { extractOriginalBoundaryFrames } from '../apps/server/src/infrastructure/original-boundary-frames.ts';

const durations = [5, 15, 30, 45, 60, 120, 180];
const brief = { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: ['10000000-0000-0000-0000-000000000001'] };
const shot = { index: 1, durationSeconds: 4, visual: 'Cup on a desk', videoPrompt: 'Cup rotating on a green desk', voiceover: 'Cup', sellingPoint: '500ml', factIds: [1] };
const plan = { title: 'Cup', creativeConcept: 'Desk scene', adaptationNotes: 'New scene and script', shots: [shot] };
function shotsFor(seconds: number): OriginalShot[] {
  return Array.from({ length: Math.ceil(seconds / 12) }, (_, index) => ({ ...shot, index: index + 1, durationSeconds: Math.min(12, seconds - index * 12) }));
}

test('all presets support exact storyboard sums without rounding provider clip durations', () => {
  for (let seconds = 1; seconds <= 12; seconds++) {
    assert.equal(originalClipSeconds(seconds), seconds);
    assert.equal(validateOriginalPlan({ ...plan, shots: [{ ...shot, durationSeconds: seconds }] }, brief).shots[0].durationSeconds, seconds);
  }
  for (const seconds of durations) {
    const result = validateOriginalPlan({ ...plan, shots: shotsFor(seconds) }, brief, '', [], seconds);
    assert.equal(result.shots.reduce((sum, s) => sum + s.durationSeconds, 0), seconds);
    assert.throws(() => validateOriginalPlan({ ...plan, shots: [shot] }, brief, '', [], seconds), /分镜总时长/);
  }
  assert.equal(originalClipSeconds(15, 'seedance-2.0'), 15);
  assert.equal(originalClipSeconds(30, 'seedance-2.5'), 30);
  for (const seconds of [0, 31, 4.5, NaN]) {
    assert.throws(() => originalClipSeconds(seconds), /时长/);
    assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...shot, durationSeconds: seconds }] }, brief), /时长/);
  }
  assert.throws(() => validateOriginalPlan({ ...plan, shots: shotsFor(181) }, brief), /180/);
  assert.throws(() => validateOriginalPlan({ ...plan, shots: Array.from({ length: 46 }, () => shot) }, brief), /45/);
});

test('real FFmpeg renders every preset with aligned timelines using only local speech and generated fixtures', { timeout: 180000 }, async () => {
  const ffmpeg = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args], { maxBuffer: 4 * 1024 * 1024, windowsHide: true, timeout: 30000 });
  let wav = ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-ar', '24000', '-f', 'wav', 'pipe:1']);
  const clipDurations = new Set([...durations.flatMap(seconds => shotsFor(seconds).map(s => s.durationSeconds)),
    ...[15, 30].flatMap(seconds => planOriginalSegments(seconds, 'seedance-2.0').segments.map(segment => segment.durationSeconds)), 8, 7]);
  const clips = new Map([...clipDurations].map(seconds => [seconds, ffmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=24:d=' + seconds, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'])]));
  let speechCalls = 0;
  const mock = createServer(async (req, res) => {
    for await (const _ of req) { /* Consume the local fixture request. */ }
    if (req.url !== '/v1/audio/speech') { res.statusCode = 404; res.end(); return; }
    speechCalls++; res.setHeader('content-type', 'audio/wav'); res.end(wav);
  });
  await new Promise<void>(resolve => mock.listen(0, '127.0.0.1', resolve));
  const speech = { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (mock.address() as { port: number }).port, apiKey: 'fixture', transcriptionModel: 'fixture', speechModel: 'fixture', voice: 'fixture' };
  try {
    for (const seconds of durations) {
      const shots = shotsFor(seconds);
      const steps:string[]=[],stages:string[]=[];
      const output = await renderOriginalScenes({ shots, size: '64x64', durationSeconds: seconds, speech,
        onStepCompleted:async step=>{steps.push(step);},onStage:async stage=>{stages.push(stage);},
        generate: async (s, index) => {assert.equal(steps.filter(step=>step==='speech').length,shots.length,'validate all speech before any paid video call');steps.push('video');return { bytes: clips.get(originalClipSeconds(s.durationSeconds))!, providerJobId: 'local-' + index, generatedAssetId: 'local-' + index };} });
      assert.ok(Math.abs(output.durationSeconds - seconds) < 1, seconds + ' seconds output duration');
      assert.equal(output.timeline[0].outputStartSeconds, 0);
      assert.equal(output.timeline.at(-1)!.outputEndSeconds, seconds);
      assert.equal(output.timeline.length, shots.length);
      assert.equal(output.timeline.reduce((sum, item) => sum + item.providerDurationSeconds, 0), seconds);
      assert.ok(output.buffer.length > 1000);
      assert.deepEqual(steps,[...shots.map(()=>'speech'),...shots.flatMap(()=>['video','segment'])]);
      assert.deepEqual(stages.slice(-6),['按画面采样对齐音轨','无损拼接画面并统一编码音轨','校验成片音画与时长','逐帧校验拼接完整性与接缝时间线','校验音轨采样与音画对齐','提取成片封面']);
      assert.equal(output.assemblyIntegrity.frameCount, seconds * 24);
      assert.equal(output.assemblyIntegrity.timelineQuantizationSeconds, 0);
      assert.equal(output.assemblyIntegrity.joins.length, shots.length - 1);
      assert.equal(output.assemblyIntegrity.continuity, 'not-assessed');
      assert.equal(output.assemblyIntegrity.sourceSha256, createHash('sha256').update(output.buffer).digest('hex'));
      assert.equal(output.audioIntegrity.sampleCount,seconds*48000);
      assert.ok(output.audioIntegrity.encoderPaddingSamples<1024);
      assert.deepEqual(output.audioIntegrity.segments.map(segment=>segment.startSample),output.timeline.map(item=>item.outputStartSeconds*48000));
    }
    assert.equal(speechCalls, durations.reduce((sum, seconds) => sum + shotsFor(seconds).length, 0));
    for (const seconds of [15,30]) {
      const segments=planOriginalSegments(seconds,'seedance-2.0').segments;
      const boundaries = new Map(await Promise.all([...new Set(segments.map(s => s.durationSeconds))].map(async duration =>
        [duration, (await extractOriginalBoundaryFrames(clips.get(duration)!, duration)).manifest] as const)));
      const requested:number[]=[];
      const output=await renderOriginalScenes({shots:segments.map(segment=>({...shot,index:segment.index,durationSeconds:segment.durationSeconds})),
        size:'64x64',durationSeconds:seconds,speech,
        generate:async(s,index)=>{requested.push(s.durationSeconds);return{bytes:clips.get(s.durationSeconds)!,providerJobId:'variable-'+index,generatedAssetId:'variable-'+index,boundaryFrames:boundaries.get(s.durationSeconds)};}});
      assert.deepEqual(requested,segments.map(segment=>segment.durationSeconds));
      assert.equal(output.timeline.at(-1)!.outputEndSeconds,seconds);
      assert.ok(Math.abs(output.durationSeconds-seconds)<0.5);
      assert.equal(output.timeline.reduce((sum,item)=>sum+item.providerDurationSeconds,0),seconds);
      assert.equal(output.assemblyIntegrity.frameCount, seconds * 24);
      assert.equal(output.audioIntegrity.sampleCount,seconds*48000);
      assert.deepEqual(output.assemblyIntegrity.segments.map(segment=>segment.frameCount),segments.map(segment=>segment.durationSeconds*24));
      assert.deepEqual(output.assemblyIntegrity.joins.map(join=>join.next.timestampSeconds),output.timeline.slice(1).map(item=>item.outputStartSeconds));
      for (const item of output.timeline) assert.deepEqual(item.boundaryFrames, boundaries.get(item.durationSeconds), 'raw generated-shot boundary provenance survives final concatenation');
    }
    await assert.rejects(() => renderOriginalScenes({ shots: [{ ...shot, durationSeconds: 5 }], size: '64x64', durationSeconds: 5, speech,
      generate: async () => ({ bytes: clips.get(8)!, providerJobId: 'wrong-eight', generatedAssetId: 'wrong-eight' }) }), /请求 5 秒，实际 8 秒/);
    const legacy = await renderOriginalScenes({ shots: [{ ...shot, durationSeconds: 5 }], size: '64x64', durationSeconds: 5, speech,
      generate: async () => ({ bytes: clips.get(8)!, providerJobId: 'already-paid-eight', generatedAssetId: 'legacy', generatedSeconds: 8 }) });
    assert.equal(legacy.timeline[0].providerDurationSeconds, 8);
    assert.ok(Math.abs(legacy.durationSeconds - 5) < 0.5);
    const renderFixture=(shots:OriginalShot[],durationSeconds?:number)=>renderOriginalScenes({shots,size:'64x64',durationSeconds,speech,
      generate:async(_,index)=>({bytes:clips.get(8)!,providerJobId:'local-audio-'+index,generatedAssetId:'local-audio-'+index,generatedSeconds:8})});
    const many=await renderFixture(Array.from({length:45},(_,index)=>({...shot,index:index+1})),180);
    assert.equal(many.assemblyIntegrity.frameCount,4320);
    assert.equal(many.audioIntegrity.sampleCount,8640000);
    assert.equal(many.audioIntegrity.segments[44].startSample,176*48000);
    assert.ok(many.audioIntegrity.encoderPaddingSamples<1024);
    wav=ffmpeg(['-f','lavfi','-i','sine=frequency=440:duration=0.52','-ar','24000','-f','wav','pipe:1']);
    const fractional=await renderFixture(Array.from({length:3},(_,index)=>({...shot,index:index+1})));
    assert.equal(fractional.assemblyIntegrity.frameCount,39);
    assert.equal(fractional.timeline.at(-1)!.outputEndSeconds,39/24);
    for(const [index,item] of fractional.timeline.entries()) {
      assert.equal(item.frameTiming.startFrame,index*13);
      assert.equal(item.frameTiming.endFrame,(index+1)*13);
      assert.equal(item.outputStartSeconds,index*13/24);
      assert.equal(item.outputEndSeconds,(index+1)*13/24);
      assert.equal(item.speechTiming.tempo,1,'rounding must not trim or speed up fractional TTS');
      assert.equal(fractional.audioIntegrity.segments[index].startSample,item.frameTiming.startFrame*2000);
      assert.ok(Math.abs(fractional.assemblyIntegrity.segments[index].first.timestampSeconds-item.outputStartSeconds)<0.000001);
    }
    assert.equal(fractional.audioIntegrity.sampleCount,fractional.assemblyIntegrity.frameCount*2000);
    assert.ok(Math.abs(fractional.assemblyIntegrity.timelineQuantizationSeconds)<3/24);
    assert.ok(fractional.audioIntegrity.encoderPaddingSamples<1024);
    wav=ffmpeg(['-f','lavfi','-i','sine=frequency=440:duration=6','-ar','24000','-f','wav','pipe:1']);
    const accelerated=await renderFixture([{...shot}],4);
    assert.equal(accelerated.audioIntegrity.sampleCount,4*48000);
    assert.equal(accelerated.assemblyIntegrity.frameCount,4*24);
    assert.equal(accelerated.timeline[0].speechTiming.tempo,1.5);
    assert.equal(accelerated.timeline[0].speechTiming.outputEndSeconds,4);
    assert.equal(accelerated.timeline[0].speechTiming.trailingPaddingSeconds,0);
    wav=ffmpeg(['-f','lavfi','-i','sine=frequency=440:duration=0.5','-ar','24000','-f','wav','pipe:1']);
    const captioned=await renderOriginalScenes({shots:[{...shot,voiceover:'FIRST'},{...shot,index:2,voiceover:'SECOND'}],size:'360x640',durationSeconds:8,speech,
      generate:async(_,index)=>({bytes:clips.get(8)!,providerJobId:'local-'+index,generatedAssetId:'local-'+index,generatedSeconds:8})});
    const dir=await mkdtemp(join(tmpdir(),'longdao-captions-test-'));
    try {
      const path=join(dir,'output.mp4');await writeFile(path,captioned.buffer);
      const frames=[0.25,4.25].map(seconds=>ffmpeg(['-ss',String(seconds),'-i',path,'-frames:v','1','-vf','crop=360:140:0:500','-pix_fmt','rgb24','-f','rawvideo','pipe:1']));
      for(const frame of frames) {
        let white=0;for(let i=0;i<frame.length;i+=3)if(frame[i]>180&&frame[i+1]>180&&frame[i+2]>180)white++;
        assert.ok(white>20,'captions must be visible in each concatenated shot');
      }
      assert.notDeepEqual(frames[0],frames[1],'second shot must use its own captions with local timing');
      for(const seconds of [1,3.95,5,7.95]) {
        const frame=ffmpeg(['-ss',String(seconds),'-i',path,'-frames:v','1','-vf','crop=360:140:0:500','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
        let white=0;for(let i=0;i<frame.length;i+=3)if(frame[i]>180&&frame[i+1]>180&&frame[i+2]>180)white++;
        assert.equal(white,0,'captions must not linger through padded silence or cross a shot boundary');
      }
      assert.equal(captioned.timeline[1].speechTiming.outputStartSeconds,4);
      assert.equal(captioned.timeline[1].speechTiming.outputEndSeconds,4.5);
      assert.equal(captioned.timeline[1].speechTiming.trailingPaddingSeconds,3.5);
      assert.notEqual(captioned.assemblyIntegrity.segments[0].first.pixelSha256, captioned.assemblyIntegrity.segments[1].first.pixelSha256, 'integrity hashes include each segment\'s burned captions, not raw provider frames');
    } finally {await rm(dir,{recursive:true,force:true});}
    await assert.rejects(()=>renderOriginalScenes({shots:[{...shot,voiceover:''}],size:'64x64',durationSeconds:4,speech,
      onStepCompleted:async()=>assert.fail('invalid speech must not count as completed'),
      generate:async()=>{assert.fail('invalid speech must not trigger a paid video call');}}));
  } finally {
    await new Promise<void>(resolve => mock.close(() => resolve()));
  }
});
