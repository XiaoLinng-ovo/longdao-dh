import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mediaTimingPolicyVersion, mediaTotalTolerance, mediaDurationReceipt, validateMediaDurationReceipt, durationRepairUpgrade } from '../apps/server/src/infrastructure/original-media-timing-policy.ts';
import { generateOriginalClip, type VideoDurationEvidence } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { planNativeTiming, inspectNativeScene, padNativePcm, type NativeMeasurement } from '../apps/server/src/infrastructure/original-native-media.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import { extractOriginalBoundaryFrames } from '../apps/server/src/infrastructure/original-boundary-frames.ts';
import { screenOutputMedia } from '../apps/server/src/infrastructure/output-media-screening.ts';
import { canRetryOutputDelivery } from '../apps/server/src/modules/output-delivery-policy.ts';

const measured = (seconds: number): NativeMeasurement => ({ containerSeconds: seconds, videoSeconds: seconds,
  videoStartSeconds: 0, audioStartSeconds: 0, decodedSamples: Math.round(seconds * 48000), sourceFrameCount: Math.round(seconds * 24), sourceFrameRate: 24 });
const timing = (seconds = 5.2, extra: Record<string, unknown> = {}) => planNativeTiming({ measurement: measured(seconds),
  requestedSeconds: 5, startFrame: 0, shotIndex: 1, cumulativeAdjustmentSeconds: 0, mediaTimingPolicyVersion: 2, totalRequestedSeconds: 15, ...extra });
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test('real 180 second target preserves bounded tails through audio, assembly and final screening', { timeout: 240000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'media-tolerance-180-'));
  try {
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v','error','-y','-f','lavfi','-i','testsrc2=s=32x32:r=24:d=9.12',
      '-f','lavfi','-i','sine=frequency=640:sample_rate=48000:duration=9.10','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ac','2',join(directory,'source.mp4')], { windowsHide: true, timeout: 30000 });
    const bytes = await readFile(join(directory,'source.mp4'));
    const shots = Array.from({ length: 20 }, (_, i) => ({ index: i + 1, durationSeconds: 9, visual: 'Cup', videoPrompt: 'Cup', voiceover: '', sellingPoint: '', factIds: [] }));
    const rendered = await renderOriginalScenes({ shots, durationSeconds: 180, size: '32x32', nativeAudio: { model: 'fixture' }, mediaTimingPolicyVersion: 2,
      generate: async () => ({ bytes, providerJobId: 'saved', generatedAssetId: 'saved' }) });
    assert.ok(rendered.durationSeconds > 182 && rendered.durationSeconds <= 183.05);
    assert.equal(rendered.audioIntegrity.sampleCount, rendered.assemblyIntegrity.frameCount * 2000);
    validateMediaDurationReceipt(rendered.mediaDuration!);
    const args = { bytes: rendered.buffer, durationSeconds: rendered.durationSeconds, width: 32, height: 32, voiceExpected: false,
      shots: rendered.timeline.map(shot => ({ index: shot.index, start: shot.outputStartSeconds, end: shot.outputEndSeconds, cameraMotionExpected: false })) };
    const screening = await screenOutputMedia({ ...args, mediaDuration: rendered.mediaDuration });
    assert.deepEqual(screening.failures, []);
    await assert.rejects(() => screenOutputMedia(args));
    const { verifyOriginalAudio } = await import('../apps/server/src/infrastructure/original-audio-integrity.ts');
    const path = join(directory, 'output.mp4');
    await writeFile(path, rendered.buffer);
    await assert.rejects(() => verifyOriginalAudio({ path, plan: rendered.audioIntegrity }), { code: 'VIDEO_AUDIO_ASSEMBLY_INVALID' });
    await verifyOriginalAudio({ path, plan: rendered.audioIntegrity, mediaDuration: rendered.mediaDuration });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('new timing budgets are bounded; old tasks stay v1 and only explicit duration failure recovery upgrades', () => {
  assert.equal(mediaTimingPolicyVersion(undefined), 1);
  assert.equal(mediaTimingPolicyVersion(2), 2);
  assert.equal(mediaTimingPolicyVersion(3), 3);
  assert.throws(() => mediaTimingPolicyVersion(4), { code: 'MEDIA_TIMING_POLICY_UNSUPPORTED' });
  assert.deepEqual([5,15,30,60,180].map(seconds => mediaTotalTolerance(seconds)), [1,1,1.5,3,3]);
  for (const value of [0,181,NaN,Infinity]) assert.throws(() => mediaTotalTolerance(value));
  const parameters = { renderMode: 'ai-original' };
  assert.equal(durationRepairUpgrade(parameters, 'ORIGINAL_NATIVE_ADJUSTMENT_LIMIT'), true);
  assert.equal(durationRepairUpgrade(parameters, 'VIDEO_PROVIDER_DURATION_MISMATCH'), true);
  assert.equal(durationRepairUpgrade(parameters, 'AI_PROVIDER_TIMEOUT'), false);
  assert.equal(durationRepairUpgrade({ ...parameters, audioMode: 'model-native', mediaTimingPolicyVersion: 2 }, 'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED'), true);
  assert.equal(durationRepairUpgrade({ ...parameters, audioMode: 'model-native', mediaTimingPolicyVersion: 3 }, 'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED'), false);
  assert.equal(durationRepairUpgrade({ ...parameters, mediaTimingPolicyVersion: 1 }, 'ORIGINAL_NATIVE_ADJUSTMENT_LIMIT'), false);
  assert.deepEqual(parameters, { renderMode: 'ai-original' });
});

test('15 second plan preserves all PCM with 5.2 second clips instead of failing the former half-second cap', () => {
  let startFrame = 0, cumulativeAdjustmentSeconds = 0;
  for (let shotIndex = 1; shotIndex <= 3; shotIndex++) {
    const { timing: clock, report } = timing(5.2, { startFrame, cumulativeAdjustmentSeconds, shotIndex });
    const pcm = Buffer.alloc(report.decodedSamples * 4, shotIndex);
    assert.deepEqual(padNativePcm(pcm, report).subarray(0, pcm.length), pcm);
    assert.equal(clock.speechTiming.tempo, 1); assert.equal(report.policy, 'native-content-preserving-v2');
    startFrame = clock.frameTiming.endFrame; cumulativeAdjustmentSeconds = report.cumulativeAdjustmentSeconds;
  }
  assert.equal(startFrame / 24, 15.625);
  assert.ok(Math.abs(cumulativeAdjustmentSeconds - 0.625) < 1e-9);
  const receipt = mediaDurationReceipt(15, startFrame / 24, false);
  assert.deepEqual(receipt.warningCodes, ['MEDIA_DURATION_ADAPTED']);
  validateMediaDurationReceipt(receipt);
  assert.throws(() => timing(5.2, { cumulativeAdjustmentSeconds: .5, mediaTimingPolicyVersion: 1 }), { code: 'ORIGINAL_NATIVE_ADJUSTMENT_LIMIT' });
});

test('new automatic tolerance does not bypass strict mode, per-shot limits, AV sync or total budget', () => {
  assert.throws(() => timing(5.2, { exact: true }), { code: 'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT' });
  for (const seconds of [5.251,4.749]) assert.throws(() => timing(seconds), { code: 'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED' });
  assert.throws(() => timing(5.2, { cumulativeAdjustmentSeconds: .8 }), { code: 'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED' });
  assert.throws(() => timing(5.2, { measurement: { ...measured(5.2), decodedSamples: Math.round(5.04 * 48000) } }), { code: 'ORIGINAL_NATIVE_AV_OUT_OF_SYNC' });
  assert.throws(() => timing(5.2, { measurement: { ...measured(5.2), decodedSamples: 0 } }), { code: 'ORIGINAL_NATIVE_TIMESTAMPS_INVALID' });
  assert.equal(canRetryOutputDelivery({ code: 'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED', stage: 'poll' }), false);
  assert.equal(canRetryOutputDelivery({ code: 'VIDEO_PROVIDER_DURATION_MISMATCH', stage: 'poll' }), false);
});

test('180 second target may preserve a bounded tail only with a valid v2 receipt', () => {
  const result = timing(5.2, { totalRequestedSeconds: 180, startFrame: 175 * 24 });
  assert.equal(result.timing.outputEndSeconds, 180 + 5 / 24);
  assert.throws(() => timing(5.2, { totalRequestedSeconds: 180, startFrame: 175 * 24, mediaTimingPolicyVersion: 1 }), { code: 'ORIGINAL_NATIVE_ADJUSTMENT_LIMIT' });
  for (const target of [15,180]) {
    validateMediaDurationReceipt(mediaDurationReceipt(target, target + mediaTotalTolerance(target), false));
    assert.throws(() => mediaDurationReceipt(target, target + mediaTotalTolerance(target) + 1/24, false));
  }
  const valid = mediaDurationReceipt(180, 181, false);
  for (const patch of [{ totalToleranceSeconds: 9 }, { warningCodes: [] }, { measuredSeconds: 185 }, { adjustmentSeconds: NaN }, { measuredSeconds: undefined }])
    assert.throws(() => validateMediaDurationReceipt({ ...valid, ...patch } as any));
});

const input = { config: { model: 'minimax-h3', baseUrl: 'https://fixture.invalid', apiKey: 'fixture-only', size: '720x1280', durationSeconds: 15 },
  seconds: 5, prompt: 'fixture', reference: Buffer.from('fixture'), pollIntervalMs: 1, onSubmitted: async (_id: string) => {} };
const mp4 = Buffer.alloc(128); mp4.write('ftyp', 4);

for (const seconds of [5,5.001,'5.088',4.99,undefined]) test('v2 reported duration ' + seconds + ' reaches download once without changing request seconds', async t => {
  let posts = 0, downloads = 0;
  t.mock.method(globalThis, 'fetch', async (url: any, options: any) => {
    if (options.method === 'POST') { posts++; assert.equal(options.body.get('seconds'), '5'); return Response.json({ id: 'paid-5', status: 'completed', ...(seconds === undefined ? {} : { seconds }) }); }
    assert.ok(String(url).endsWith('/paid-5/content')); downloads++; return new Response(mp4);
  });
  const result = await generateOriginalClip({ ...input, mediaTimingPolicyVersion: 2 });
  assert.equal(posts, 1); assert.equal(downloads, 1);
  assert.equal(result.durationEvidence?.requestedSeconds, 5);
  assert.equal(result.durationEvidence?.metadataMissing, seconds === undefined);
});

for (const seconds of [8,4,5.251,NaN,null,'',' ',{},true,'5s','5.1secret']) test('invalid or tier-changing upstream duration ' + JSON.stringify(seconds) + ' keeps job without resubmission', async t => {
  let posts = 0, saved = '', evidence: VideoDurationEvidence | undefined;
  t.mock.method(globalThis, 'fetch', async (_url: any, options: any) => {
    assert.equal(options.method, 'POST'); posts++; return Response.json({ id: 'paid-unknown', status: 'completed', seconds });
  });
  await assert.rejects(() => generateOriginalClip({ ...input, mediaTimingPolicyVersion: 2,
    onSubmitted: async id => { saved = id; }, onDurationEvidence: async value => { evidence = value; } }), { code: 'VIDEO_PROVIDER_DURATION_MISMATCH' });
  assert.equal(posts, 1); assert.equal(saved, 'paid-unknown'); assert.ok(evidence);
  assert.ok(!JSON.stringify(evidence).includes('secret'));
});

test('polling and resume retain decimal evidence even when completed metadata omits seconds', async t => {
  let calls = 0, evidence: VideoDurationEvidence | undefined;
  t.mock.method(globalThis, 'fetch', async (url: any, options: any) => {
    calls++;
    if (String(url).endsWith('/content')) return new Response(mp4);
    if (options.method === 'POST') return Response.json({ id: 'paid', status: 'queued', seconds: '5.088' });
    return Response.json({ id: 'paid', status: 'completed' });
  });
  const result = await generateOriginalClip({ ...input, mediaTimingPolicyVersion: 2, onDurationEvidence: async value => { evidence = value; } });
  assert.equal(calls, 3); assert.equal(evidence?.reportedMaxSeconds, 5.088); assert.equal(evidence?.metadataMissing, true);
  const resumed = await generateOriginalClip({ ...input, mediaTimingPolicyVersion: 2, existingJobId: 'paid', previousDurationEvidence: result.durationEvidence });
  assert.equal(resumed.durationEvidence?.reportedMaxSeconds, 5.088); assert.equal(calls, 5);
  await assert.rejects(() => generateOriginalClip({ ...input, mediaTimingPolicyVersion: 2, existingJobId: 'paid',
    previousDurationEvidence: { ...result.durationEvidence!, reportedMaxSeconds: 8 } }), { code: 'VIDEO_PROVIDER_DURATION_MISMATCH' });
  assert.equal(calls, 6);
  for (const patch of [{ reportedMinSeconds: 6, reportedMaxSeconds: 5 }, { reportedMinSeconds: null, reportedMaxSeconds: 5 }]) {
    await assert.rejects(() => generateOriginalClip({ ...input, mediaTimingPolicyVersion: 2, existingJobId: 'paid',
      previousDurationEvidence: { ...result.durationEvidence!, ...patch } }), { code: 'VIDEO_PROVIDER_DURATION_MISMATCH' });
    assert.equal(calls, 6);
  }
});

test('real FFmpeg v2 renders drifted clips with intact PCM and screens the matching output receipt', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'media-tolerance-v2-'));
  try {
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v','error','-y','-f','lavfi','-i','testsrc2=s=64x64:r=24:d=5.2',
      '-f','lavfi','-i','sine=frequency=640:sample_rate=48000:duration=5.2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ac','2',join(directory,'source.mp4')], { windowsHide: true, timeout: 30000 });
    const bytes = await readFile(join(directory,'source.mp4'));
    const source = await inspectNativeScene({ path: join(directory,'source.mp4'), pcmPath: join(directory,'source.pcm'), shotIndex: 1 });
    const shots = [1,2,3].map(index => ({ index, durationSeconds: 5, visual: 'Cup', videoPrompt: 'Cup', voiceover: '', sellingPoint: '', factIds: [] }));
    let reads = 0;
    const args = { shots, durationSeconds: 15, size: '64x64', nativeAudio: { model: 'fixture' },
      generate: async () => { reads++; return { bytes, providerJobId: 'saved', generatedAssetId: 'saved' }; } };
    await assert.rejects(() => renderOriginalScenes(args), { code: 'ORIGINAL_NATIVE_ADJUSTMENT_LIMIT' });
    reads = 0;
    const rendered = await renderOriginalScenes({ ...args, mediaTimingPolicyVersion: 2 });
    assert.equal(reads, 3); assert.ok(rendered.durationSeconds > 15.5 && rendered.durationSeconds <= 16);
    assert.equal(rendered.audioIntegrity.sampleCount, rendered.assemblyIntegrity.frameCount * 2000);
    assert.deepEqual(rendered.timeline.map(shot => shot.nativeTiming!.sourcePcmSha256), [1,2,3].map(() => digest(source.pcm)));
    const padded = padNativePcm(source.pcm, rendered.timeline[0].nativeTiming!);
    assert.equal(rendered.audioIntegrity.pcmSha256, digest(Buffer.concat([padded,padded,padded])));
    const { manifest } = await extractOriginalBoundaryFrames(bytes, 5, undefined, 2);
    assert.ok(manifest.durationSeconds > 5);
    const screening = await screenOutputMedia({ bytes: rendered.buffer, durationSeconds: rendered.durationSeconds, mediaDuration: rendered.mediaDuration,
      width: 64, height: 64, voiceExpected: false, shots: rendered.timeline.map(shot => ({ index: shot.index, start: shot.outputStartSeconds, end: shot.outputEndSeconds, cameraMotionExpected: false })) });
    assert.equal(screening.failures.length, 0);
    await assert.rejects(() => screenOutputMedia({ bytes: rendered.buffer, durationSeconds: rendered.durationSeconds, mediaDuration: { ...rendered.mediaDuration!, outputSeconds: 15 },
      width: 64, height: 64, voiceExpected: false, shots: [] }));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
