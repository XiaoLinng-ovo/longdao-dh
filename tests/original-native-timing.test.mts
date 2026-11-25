import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspectNativeScene, inspectNativeBytes, planNativeTiming, padNativePcm, OriginalNativeMediaError,
  type NativeMeasurement } from '../apps/server/src/infrastructure/original-native-media.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import { taskFailureRecord } from '../apps/server/src/infrastructure/task-failure-record.ts';

const measurement = (seconds = 8): NativeMeasurement => ({ containerSeconds: seconds, videoSeconds: seconds,
  videoStartSeconds: 0, audioStartSeconds: 0, decodedSamples: Math.round(seconds * 48000), sourceFrameCount: Math.round(seconds * 24), sourceFrameRate: 24 });
const plan = (m = measurement(), extra = {}) => planNativeTiming({ measurement: m, requestedSeconds: 8,
  startFrame: 0, shotIndex: 1, cumulativeAdjustmentSeconds: 0, ...extra });
const hasCode = (code: string) => (error: unknown) => {
  assert.ok(error instanceof OriginalNativeMediaError);
  assert.equal(error.code, code); assert.match(error.message, /不会自动重新付费生成/); return true;
};
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test('native timing preserves the entire decoded tail of the reported 8-second clip', () => {
  const m = { ...measurement(), containerSeconds: 8.096, videoSeconds: 193 / 24, sourceFrameCount: 193, decodedSamples: 389120 };
  const before = structuredClone(m), { timing, report } = plan(m);
  assert.deepEqual(m, before);
  assert.equal(timing.frameTiming.endFrame, 195); assert.equal(report.outputSeconds, 8.125);
  assert.equal(timing.frameTiming.requestedDurationSeconds, 8); assert.equal(timing.speechTiming.tempo, 1);
  assert.equal(report.trailingAudioSamples, 880); assert.ok(Math.abs(report.trailingVideoSeconds - 2 / 24) < 1e-9);
  const pcm = Buffer.alloc(m.decodedSamples * 4, 71), padded = padNativePcm(pcm, report);
  assert.equal(padded.length, 390000 * 4); assert.deepEqual(padded.subarray(0, pcm.length), pcm);
  assert.ok(padded.subarray(pcm.length).every(sample => sample === 0));
});

test('reported five-second clip preserves all 244736 audio samples without implicit exact mode', () => {
  const m = {...measurement(5),containerSeconds:5.088,videoSeconds:121/24,sourceFrameCount:121,decodedSamples:244736};
  const {timing,report}=plan(m,{requestedSeconds:5});
  assert.equal(report.outputSeconds,5.125);
  assert.equal(report.adjustmentSeconds,0.125);
  assert.equal(report.timingMode,'preserve-native');
  assert.equal(report.adaptation,'padded');
  assert.equal(timing.frameTiming.endFrame,123);
  const pcm=Buffer.alloc(m.decodedSamples*4,83),padded=padNativePcm(pcm,report);
  assert.deepEqual(padded.subarray(0,pcm.length),pcm);
  assert.equal(padded.length,246000*4);
  assert.throws(()=>plan(m,{requestedSeconds:5,exact:true}),hasCode('ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT'));
});

test('short native clips are padded without stretching and standard source rates share the output frame clock', () => {
  for(const rate of [24,25,30]) {
    const m={...measurement(4.8),sourceFrameRate:rate,sourceFrameCount:Math.round(4.8*rate)};
    const {timing,report}=plan(m,{requestedSeconds:5});
    assert.equal(report.outputSeconds,5);
    assert.equal(report.adaptation,'padded');
    assert.equal(timing.speechTiming.tempo,1);
    assert.equal(report.timingMode,'preserve-native');
    assert.ok(Math.abs(report.trailingVideoSeconds-0.2)<1e-8);
    assert.equal(report.trailingAudioSamples,9600);
  }
});

test('native timing enforces shot, endpoint and cumulative limits including frame quantization', () => {
  assert.equal(plan(measurement(8.25)).report.outputSeconds, 8.25);
  assert.throws(() => plan(measurement(8.251)), hasCode('ORIGINAL_NATIVE_DURATION_MISMATCH'));
  assert.throws(() => plan(measurement(7.749)), hasCode('ORIGINAL_NATIVE_DURATION_MISMATCH'));
  assert.doesNotThrow(() => plan({ ...measurement(), decodedSamples: 8.15 * 48000 }));
  assert.throws(() => plan({ ...measurement(), decodedSamples: 8.1501 * 48000 | 0 }), hasCode('ORIGINAL_NATIVE_AV_OUT_OF_SYNC'));
  assert.equal(plan(measurement(8.25), { cumulativeAdjustmentSeconds: 0.25 }).report.cumulativeAdjustmentSeconds, 0.5);
  assert.throws(() => plan(measurement(8.25), { cumulativeAdjustmentSeconds: 0.2501 }), hasCode('ORIGINAL_NATIVE_ADJUSTMENT_LIMIT'));
  assert.throws(() => plan(measurement(8.24), { requestedSeconds: 7.99 }), hasCode('ORIGINAL_NATIVE_ADJUSTMENT_LIMIT'));
  assert.throws(() => plan(measurement(8.01), { exact: true }), hasCode('ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT'));
  assert.doesNotThrow(() => plan(measurement(), { exact: true }));
  assert.throws(() => plan(measurement(8.25), { startFrame: 172 * 24 }), hasCode('ORIGINAL_NATIVE_ADJUSTMENT_LIMIT'));
  const longest = plan(measurement(24.125), { requestedSeconds: 24 });
  assert.equal(longest.report.outputSeconds, 24.125);
});

test('native timing rejects invalid inputs and preserves relative AV starts with silence or frozen frames', () => {
  for (const field of Object.keys(measurement())) assert.throws(() => plan({ ...measurement(), [field]: NaN }), hasCode('ORIGINAL_NATIVE_TIMESTAMPS_INVALID'));
  for (const extra of [{ startFrame: -1 }, { startFrame: 0.5 }, { shotIndex: 0 }, { cumulativeAdjustmentSeconds: -1 }]) {
    assert.throws(() => plan(measurement(), extra), hasCode('ORIGINAL_NATIVE_TIMESTAMPS_INVALID'));
  }
  assert.throws(() => plan({ ...measurement(), audioStartSeconds: 0.051 }), hasCode('ORIGINAL_NATIVE_TIMESTAMPS_INVALID'));
  const pcm = Buffer.alloc(8 * 48000 * 4, 29);
  const laterAudio = plan({ ...measurement(), audioStartSeconds: 0.02 }).report;
  assert.equal(laterAudio.leadingAudioSamples, 960); assert.equal(laterAudio.leadingVideoSeconds, 0);
  const padded = padNativePcm(pcm, laterAudio);
  assert.ok(padded.subarray(0, 960 * 4).every(value => value === 0));
  assert.deepEqual(padded.subarray(960 * 4, 960 * 4 + pcm.length), pcm);
  const earlierAudio = plan({ ...measurement(), audioStartSeconds: -0.02 }).report;
  assert.equal(earlierAudio.leadingVideoSeconds, 0.02); assert.equal(earlierAudio.leadingAudioSamples, 0);
  const commonOffset = plan({ ...measurement(), audioStartSeconds: 0.04, videoStartSeconds: 0.04 });
  assert.equal(commonOffset.report.outputSeconds, 8);
  assert.throws(() => padNativePcm(Buffer.alloc(0), laterAudio), { code: 'ORIGINAL_NATIVE_AUDIO_INVALID' });
});

test('native diagnostics preserve numeric measurements but never raw scripts or credentials', () => {
  const error = new OriginalNativeMediaError('ORIGINAL_NATIVE_ADJUSTMENT_LIMIT', 'bounded failure', {
    timingPolicy: 'native-content-preserving-v1', variantIndex: 2, shotIndex: 3, requestedSeconds: 8,
    outputSeconds: 8.25, decodedSamples: 396000, avDifferenceSeconds: 0.02, cumulativeAdjustmentSeconds: 0.75,
    apiKey: 'fixture-private', prompt: 'fixture-private', transcript: 'fixture-private',
  });
  const record = taskFailureRecord({ source: 'generation:native-media', taskId: 'fixture', error, details: error.details });
  assert.equal(record.errorCode, error.code); assert.equal(record.details.decodedSamples, 396000);
  assert.equal(record.details.variantIndex, 2); assert.equal(record.details.cumulativeAdjustmentSeconds, 0.75);
  assert.ok(!JSON.stringify(record).includes('fixture-private'));
});

test('native media inspection rejects broken timelines and renderer preserves multi-shot PCM and final clock', { timeout: 120000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'longdao-native-timing-'));
  const run = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', ...args],
    { cwd: directory, windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  const fixture = (name: string, fps: number, extra: string[] = []) => run(['-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=' + fps + ':d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=640:sample_rate=48000:duration=4', ...extra,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', name]);
  const inspect = (name: string) => inspectNativeScene({ path: join(directory, name), pcmPath: join(directory, name + '.pcm'), shotIndex: 1 });
  try {
    fixture('source.mp4', 24);
    const source = await inspect('source.mp4'), bytes = await readFile(join(directory, 'source.mp4'));
    await t.test('five-second cached shot completes local rendering with full audio; strict mode still rejects the same bytes', async()=>{
      run(['-f','lavfi','-i','testsrc2=s=64x64:r=24:d=5.041666667','-f','lavfi','-i','sine=frequency=640:sample_rate=48000:duration=5.088','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ac','2','five.mp4']);
      const five=await readFile(join(directory,'five.mp4')),decoded=await inspect('five.mp4');
      const shot={index:1,durationSeconds:5,visual:'Cup',videoPrompt:'Cup',voiceover:'Saved words.',subtitle:'Saved caption.',sellingPoint:'Cup',factIds:[1]};
      let reads=0;
      const input={shots:[shot],durationSeconds:5,size:'64x64',nativeAudio:{model:'fixture'},generate:async()=>{reads++;return {bytes:five,providerJobId:'saved-job',generatedAssetId:'saved-asset'};}};
      const rendered=await renderOriginalScenes(input);
      assert.ok(rendered.durationSeconds>=5&&rendered.durationSeconds<=5.25);
      assert.equal(rendered.timeline[0].nativeTiming?.timingMode,'preserve-native');
      assert.equal(rendered.timeline[0].nativeTiming?.sourcePcmSha256,hash(decoded.pcm));
      assert.equal(rendered.timeline[0].generatedAssetId,'saved-asset');
      assert.equal(rendered.timeline[0].savedCaptions?.map(c=>c.voiceover).join(''),'Saved caption.');
      assert.equal(rendered.audioIntegrity.sampleCount,rendered.assemblyIntegrity.frameCount*2000);
      await assert.rejects(()=>renderOriginalScenes({...input,nativeAudio:{model:'fixture',exactDuration:true}}),{code:'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT'});
      assert.equal(reads,2);
    });
    await t.test('24/25/30fps decoded clocks retain AAC tails without tempo changes', async () => {
      for (const fps of [24, 25, 30]) {
        const name = 'fps-' + fps + '.mp4'; fixture(name, fps);
        const decoded = await inspect(name), planned = plan(decoded.measurement, { requestedSeconds: 4 });
        assert.equal(decoded.measurement.sourceFrameCount, fps * 4); assert.equal(decoded.measurement.sourceFrameRate, fps);
        assert.ok(decoded.measurement.decodedSamples >= 4 * 48000);
        assert.equal(planned.timing.speechTiming.tempo, 1);
        assert.deepEqual(padNativePcm(decoded.pcm, planned.report).subarray(0, decoded.pcm.length), decoded.pcm);
      }
    });
    await t.test('missing audio, corrupt bytes and internal AV gaps fail closed', async () => {
      run(['-i', 'source.mp4', '-c:v', 'copy', '-an', 'silent.mp4']);
      await assert.rejects(() => inspect('silent.mp4'), { code: 'ORIGINAL_NATIVE_AUDIO_MISSING' });
      await assert.rejects(() => inspectNativeBytes(Buffer.from('invalid video'), 1), { code: 'ORIGINAL_NATIVE_MEDIA_INVALID' });
      fixture('audio-gap.mp4', 24, ['-af', "aselect='not(between(t,1,1.2))'"]);
      await assert.rejects(() => inspect('audio-gap.mp4'), { code: 'ORIGINAL_NATIVE_TIMESTAMPS_INVALID' });
      fixture('video-gap.mp4', 24, ['-vf', "select='not(between(t,1,1.3))'", '-fps_mode', 'vfr']);
      await assert.rejects(() => inspect('video-gap.mp4'), { code: 'ORIGINAL_NATIVE_TIMESTAMPS_INVALID' });
    });
    await t.test('exact mode refuses tail clipping before later generation or ASR calls', async () => {
      let calls = 0;
      const shot = { index: 1, durationSeconds: 4, visual: 'Cup', videoPrompt: 'Cup', voiceover: 'Cup', sellingPoint: 'Cup', factIds: [1] };
      await assert.rejects(() => renderOriginalScenes({ shots: [shot, { ...shot, index: 2 }], size: '64x64',
        nativeAudio: { model: 'fixture', exactDuration: true, transcribe: async () => assert.fail('must reject before ASR') },
        generate: async () => { calls++; return { bytes, providerJobId: 'cached', generatedAssetId: 'cached' }; } }), { code: 'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT' });
      assert.equal(calls, 1);
    });
    await t.test('two-shot rendering shifts later subtitles and preserves the entire source PCM before final AAC encoding', async () => {
      let asr = 0, calls = 0;
      const shot = { index: 1, durationSeconds: 4, visual: 'Cup', videoPrompt: 'Cup', voiceover: 'Cup', sellingPoint: 'Cup', factIds: [1] };
      const perShot = plan(source.measurement, { requestedSeconds: 4 }).report;
      const result = await renderOriginalScenes({ shots: [shot, { ...shot, index: 2 }], size: '64x64', durationSeconds: 8,
        nativeAudio: { model: 'fixture', transcribe: async (_audio, duration) => {
          asr++; assert.equal(duration, perShot.outputSeconds);
          return { text: 'Cup', segments: [{ start: 0.2, end: 4.005, text: 'Cup' }] };
        } },
        generate: async () => { calls++; return { bytes, providerJobId: 'cached', generatedAssetId: 'cached', generatedSeconds: 4 }; } });
      assert.equal(calls, 2); assert.equal(asr, 2);
      assert.equal(result.timeline[1].outputStartSeconds, perShot.outputSeconds);
      assert.equal(result.timeline[1].speechTiming.outputStartSeconds, perShot.outputSeconds + 0.2);
      assert.equal(result.timeline[1].speechTiming.outputEndSeconds, perShot.outputSeconds + 4.005);
      assert.equal(result.timeline[1].nativeTiming?.cumulativeAdjustmentSeconds, 2 * perShot.adjustmentSeconds);
      assert.equal(result.assemblyIntegrity.frameCount, 2 * perShot.outputSeconds * 24);
      assert.equal(result.audioIntegrity.sampleCount, result.assemblyIntegrity.frameCount * 2000);
      assert.ok(result.audioIntegrity.encoderPaddingSamples < 1024);
      const padded = padNativePcm(source.pcm, perShot);
      assert.deepEqual(result.audioIntegrity.segments.map(segment => segment.pcmSha256), [hash(padded), hash(padded)]);
      assert.deepEqual(result.timeline.map(item => item.nativeTiming?.sourcePcmSha256), [hash(source.pcm), hash(source.pcm)]);
      assert.equal(result.audioIntegrity.pcmSha256, hash(Buffer.concat([padded, padded])));
      await writeFile(join(directory, 'result.mp4'), result.buffer);
    });
    await t.test('local native encode failure keeps measurements and never advances to another paid shot', async child => {
      const spawn = childProcess.spawn;
      child.mock.method(childProcess, 'spawn', (binary: string, args: readonly string[], options: object) => {
        if (args.includes('segment-0.mp4')) return spawn(process.execPath, ['-e', 'process.exit(1)'], options);
        return spawn(binary, args, options);
      });
      syncBuiltinESMExports();
      let calls = 0;
      const shot = { index: 1, durationSeconds: 4, visual: 'Cup', videoPrompt: 'Cup', voiceover: 'Cup', sellingPoint: 'Cup', factIds: [1] };
      try {
        await assert.rejects(() => renderOriginalScenes({ shots: [shot, { ...shot, index: 2 }], size: '64x64',
          nativeAudio: { model: 'fixture', transcribe: async () => ({ text: 'Cup', segments: [{ start: 0, end: 3, text: 'Cup' }] }) },
          generate: async () => { calls++; return { bytes, providerJobId: 'cached', generatedAssetId: 'cached' }; } }), (error: any) => {
          assert.equal(error.code, 'ORIGINAL_NATIVE_RENDER_FAILED'); assert.equal(error.details.shotIndex, 1);
          assert.equal(error.details.stage, 'segment-encode'); assert.equal(error.details.decodedSamples, source.measurement.decodedSamples); return true;
        });
        assert.equal(calls, 1);
      } finally { child.mock.restoreAll(); syncBuiltinESMExports(); }
    });
    await t.test('pre-aborted native validation preserves the original cancellation object', async () => {
      const controller = new AbortController(), error = new Error('fixture-stop'); controller.abort(error);
      await assert.rejects(() => inspectNativeBytes(bytes, 1, controller.signal), value => value === error);
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

