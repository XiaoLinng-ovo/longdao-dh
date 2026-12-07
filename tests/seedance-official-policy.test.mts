import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { videoClipDurations, exactVideoClipSeconds } from '../apps/server/src/infrastructure/ai-providers/video-duration.ts';
import { videoRequestSpec } from '../apps/server/src/infrastructure/ai-providers/video-request.ts';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { compileVideoGenerationPlan, assertVideoGenerationPlan } from '../apps/server/src/infrastructure/original-generation-clips.ts';
import { planOriginalSegments } from '../apps/server/src/infrastructure/original-segmentation.ts';
import { planNativeTiming, inspectNativeScene } from '../apps/server/src/infrastructure/original-native-media.ts';
import { mediaDurationReceipt, validateMediaDurationReceipt } from '../apps/server/src/infrastructure/original-media-timing-policy.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import { extractOriginalBoundaryFrames, assertOriginalBoundarySource } from '../apps/server/src/infrastructure/original-boundary-frames.ts';
import { screenOutputMedia } from '../apps/server/src/infrastructure/output-media-screening.ts';

const brief = { name: 'Cup', appearance: 'White cup', facts: ['Has lid'], prohibitedClaims: '', imageAssetIds: [] };
const method = { hookPattern: 'Demo', pacing: 'Quick', demonstration: 'Open lid', conversion: 'Details', reusableTechniques: ['Demo'], avoidCopying: ['Source'] };
const draft = (seconds: number, model = 'seedance-2.0', director = false) => {
  const value = JSON.parse(originalPrompt('storyboard', { productBrief: brief, creativeMethod: method, durationSeconds: seconds,
    videoGenerationModel: model, scriptExpressivenessVersion: 1, ...(director ? { directorPlanVersion: 1 } : {}) }).userPrompt).requiredOutput;
  delete value.adaptation;
  return value;
};

test('all supported Seedance names share official duration capability and verified gateway routing', () => {
  for (const model of ['seedance-2.0', 'Seedance-2.0', 'vendor/seedance-2.0', 'doubao-seedance-2-0-260128']) {
    assert.deepEqual(videoClipDurations(model), Array.from({ length: 12 }, (_, i) => i + 4));
    assert.throws(() => exactVideoClipSeconds(3, model));
    assert.ok(videoRequestSpec({ model, baseUrl: 'https://ai.longdaoec.com/v1', size: '720x1280', audioMode: 'model-native' }));
  }
  assert.equal(videoClipDurations('seedance-2.5').at(-1), 30);
});

test('15s and 30s model-legal director clips retain fast beats without an artificial 12s or four-beat ceiling', () => {
  for (const [seconds, model] of [[15, 'seedance-2.0'], [30, 'seedance-2.5']] as const) {
    const value = draft(seconds, model, true);
    const plan = validateOriginalPlan(value, brief, '', [], seconds);
    const execution = compileVideoGenerationPlan([plan], model);
    assert.equal(execution.requestCount, 1);
    assert.equal(plan.shots[0].durationSeconds, seconds);
    assert.equal(plan.shots[0].shotPlan!.actionBeats.length, Math.ceil(seconds / 3) + 1);
    assert.ok(plan.storyTimeline!.beats.every(beat => beat.range.endSeconds - beat.range.startSeconds <= 3));
    assert.deepEqual(planOriginalSegments(seconds, model).segments.map(clip => clip.durationSeconds), [seconds]);
  }
});

test('old confirmed capabilities can resume unchanged; altered models and clip durations still cannot', () => {
  const value = draft(5), plan = validateOriginalPlan(value, brief, '', [], 5);
  const current = compileVideoGenerationPlan([plan], 'seedance-2.0');
  const { sha256: _hash, ...body } = current;
  const old = { ...body, allowedDurationSeconds: body.allowedDurationSeconds.filter(seconds => seconds <= 12) };
  const confirmed = { ...old, sha256: createHash('sha256').update(JSON.stringify(old)).digest('hex') };
  assert.doesNotThrow(() => assertVideoGenerationPlan(confirmed, [plan], 'seedance-2.0'));
  assert.throws(() => assertVideoGenerationPlan(confirmed, [plan], 'seedance-2.5'));
  const changed = structuredClone(confirmed); changed.variants[0].clips[0].requestedDurationSeconds = 6;
  assert.throws(() => assertVideoGenerationPlan(changed, [plan], 'seedance-2.0'));
});

test('malformed optional guidance cannot block an executable plan or discard its core beats', () => {
  const value = draft(15);
  Object.assign(value.shots[0], { camera: null, soundEffect: {}, analysis: [] });
  Object.assign(value, { musicSuggestion: {}, logicSteps: [null], productionTips: false });
  const plan = validateOriginalPlan(value, brief, '', [], 15);
  assert.equal(plan.shots[0].camera, undefined);
  assert.equal(plan.storyTimeline!.beats.length, 6);
});

test('prompts above 12000 characters are transmitted unchanged, once, with no paid retry', async t => {
  let posts = 0, saved = '', sent = '';
  const prompt = 'Current action '.repeat(1200), mp4 = Buffer.alloc(128); mp4.write('ftyp', 4);
  t.mock.method(globalThis, 'fetch', async (_url: any, options: any) => {
    if (options.method === 'POST') {
      posts++; sent = options.body.get('prompt');
      assert.equal(options.body.get('seconds'), '15');
      return Response.json({ id: 'paid-once', status: 'completed', seconds: 15 });
    }
    return new Response(mp4);
  });
  await generateOriginalClip({ config: { model: 'seedance-2.0', baseUrl: 'https://fixture.invalid', apiKey: 'fixture', size: '720x1280', durationSeconds: 15 },
    prompt, seconds: 15, reference: Buffer.from('fixture'), mediaTimingPolicyVersion: 3, onSubmitted: async id => { saved = id; } });
  assert.ok(prompt.length > 12000); assert.equal(sent, prompt); assert.equal(posts, 1); assert.equal(saved, 'paid-once');
});

test('v3 accepts the official fractional frame tail but retains strict mode, corruption and legacy-policy checks', () => {
  const measurement = { containerSeconds: 133 / 24, videoSeconds: 133 / 24, videoStartSeconds: 0, audioStartSeconds: 0,
    decodedSamples: 266000, sourceFrameCount: 133, sourceFrameRate: 24 };
  const input = { measurement, requestedSeconds: 5, startFrame: 0, shotIndex: 1, cumulativeAdjustmentSeconds: 0,
    totalRequestedSeconds: 15, clipCount: 3, mediaTimingPolicyVersion: 3 as const };
  const result = planNativeTiming(input);
  assert.equal(result.report.outputSeconds, 133 / 24);
  assert.throws(() => planNativeTiming({ ...input, mediaTimingPolicyVersion: 2 }));
  assert.throws(() => planNativeTiming({ ...input, exact: true }), { code: 'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT' });
  assert.throws(() => planNativeTiming({ ...input, measurement: { ...measurement, videoSeconds: 6 } }));
  const receipt = mediaDurationReceipt(15, 16.625, false, 16.625, 3, 3);
  validateMediaDurationReceipt(receipt);
  assert.throws(() => validateMediaDurationReceipt({ ...receipt, clipCount: 99 }));
  assert.throws(() => mediaDurationReceipt(15, 18.1, false, 18.1, 3, 3));
  let frame = 0, cumulative = 0;
  for (let i = 0; i < 12; i++) {
    const measurement = { containerSeconds: 373 / 24, videoSeconds: 373 / 24, videoStartSeconds: 0, audioStartSeconds: 0,
      decodedSamples: 746000, sourceFrameCount: 373, sourceFrameRate: 24 };
    const next = planNativeTiming({ measurement, requestedSeconds: 15, startFrame: frame, shotIndex: i + 1, cumulativeAdjustmentSeconds: cumulative,
      totalRequestedSeconds: 180, clipCount: 12, mediaTimingPolicyVersion: 3 });
    frame = next.timing.frameTiming.endFrame; cumulative = next.report.cumulativeAdjustmentSeconds;
  }
  assert.ok(cumulative > 3);
  validateMediaDurationReceipt(mediaDurationReceipt(180, frame / 24, false, frame / 24, 3, 12));
});

test('real 30s model output survives boundary extraction, native decoding, assembly and screening', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'seedance-official-'));
  try {
    const path = join(directory, 'source.mp4');
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=32x32:r=24:d=30.54',
      '-f', 'lavfi', '-i', 'sine=frequency=640:sample_rate=48000:duration=30.54', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ac', '2', path], { windowsHide: true, timeout: 30000 });
    const bytes = await readFile(path);
    const { manifest } = await extractOriginalBoundaryFrames(bytes, 30, undefined, 3);
    assertOriginalBoundarySource(bytes, manifest, 3);
    const source = await inspectNativeScene({ path, pcmPath: join(directory, 'source.pcm'), shotIndex: 1 });
    assert.ok(source.measurement.videoSeconds > 30.5);
    const shot = { index: 1, durationSeconds: 30, visual: 'Cup', videoPrompt: 'Cup', voiceover: '', sellingPoint: '', factIds: [] };
    let requests = 0;
    const output = await renderOriginalScenes({ shots: [shot], durationSeconds: 30, size: '32x32', nativeAudio: { model: 'seedance-2.5' },
      mediaTimingPolicyVersion: 3, generate: async () => { requests++; return { bytes, providerJobId: 'saved', generatedAssetId: 'saved' }; } });
    assert.equal(requests, 1); assert.ok(output.durationSeconds > 30.5 && output.durationSeconds <= 31);
    assert.equal(output.mediaDuration!.version, 3); assert.equal(output.mediaDuration!.clipCount, 1);
    assert.equal(output.audioIntegrity.sampleCount, output.assemblyIntegrity.frameCount * 2000);
    assert.equal(output.timeline[0].nativeTiming!.sourcePcmSha256, source.sourcePcmSha256);
    validateMediaDurationReceipt(output.mediaDuration!);
    const screening = await screenOutputMedia({ bytes: output.buffer, durationSeconds: output.durationSeconds, mediaDuration: output.mediaDuration,
      width: 32, height: 32, voiceExpected: false,
      shots: output.timeline.map(clip => ({ index: clip.index, start: clip.outputStartSeconds, end: clip.outputEndSeconds, cameraMotionExpected: false })) });
    assert.deepEqual(screening.failures, []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
