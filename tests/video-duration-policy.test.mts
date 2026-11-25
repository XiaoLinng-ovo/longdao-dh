import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { test } from 'node:test';
import { assertVideoPlanDurations, assertVideoTargetDuration, exactVideoClipSeconds, videoClipDurations, VideoDurationError } from '../apps/server/src/infrastructure/ai-providers/video-duration.ts';
import { generateOriginalClip, VideoProviderError } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';

const mp4 = Buffer.alloc(128);
mp4.write('ftyp', 4);

async function fixture(handler: RequestListener, run: (input: Parameters<typeof generateOriginalClip>[0]) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run({ config: { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
      apiKey: 'fixture-secret', model: 'minimax-h3', size: '720x1280', durationSeconds: 5 },
      seconds: 5, prompt: 'A new product scene', reference: Buffer.from('fixture-image'),
      pollIntervalMs: 1, onSubmitted: async () => undefined });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test('exact durations are model-aware and never rounded up', () => {
  for (const model of ['minimax-h3', 'minimax-h3-highspeed', 'minimax-h3-lite', 'minimax-h3-max', 'gateway/custom-video']) {
    assert.equal(exactVideoClipSeconds(5, model), 5);
    assert.doesNotThrow(() => assertVideoTargetDuration(5, model));
  }
  assert.deepEqual(videoClipDurations('sora-2'), [4, 8, 12]);
  for (const model of ['sora-2', 'sora-2-pro', 'openai/sora-2-2025-10-06']) {
    assert.throws(() => exactVideoClipSeconds(5, model), VideoDurationError);
    assert.throws(() => assertVideoTargetDuration(5, model), /不会生成更长视频再压缩/);
  }
  for (const value of [0, 13, 4.5, NaN, Infinity]) assert.throws(() => exactVideoClipSeconds(value, 'minimax-h3'), VideoDurationError);
  assert.throws(() => exactVideoClipSeconds(3, 'minimax-h3'), /不支持 3 秒/);
  assert.throws(() => exactVideoClipSeconds(4, 'minimax-h3-max'), /不支持 4 秒/);
  for (const value of [0, -1, NaN, 181, 5.5]) assert.throws(() => assertVideoTargetDuration(value, 'minimax-h3'), VideoDurationError);
  for (const value of [5, 15, 30, 45, 60, 120, 180]) assert.doesNotThrow(() => assertVideoTargetDuration(value, 'minimax-h3'));
});

test('all variants are preflighted before any paid shots start', () => {
  assert.throws(() => assertVideoPlanDurations([{ shots: [{ durationSeconds: 5 }] }, { shots: [{ durationSeconds: 3 }] }], 'minimax-h3'), /第 2 版第 1 个镜头.*不支持 3 秒/);
  assert.doesNotThrow(() => assertVideoPlanDurations([{ shots: [{ durationSeconds: 5 }, { durationSeconds: 10 }] }], 'minimax-h3'));
  assert.doesNotThrow(() => assertVideoPlanDurations([{ shots: [{ durationSeconds: 3 }, { durationSeconds: 5 }] }], 'seedance-2.0-mini', new Set(['1:1'])));
  assert.throws(() => assertVideoPlanDurations([{ shots: [{ durationSeconds: 3 }, { durationSeconds: 2 }] }], 'seedance-2.0-mini', new Set(['1:1'])), /第 1 版第 2 个镜头/);
});

test('Seedance validates exact gateway limits while storyboard shots retain their 12-second cap', () => {
  for (const model of ['seedance-2.0', 'seedance-2.0-mini']) {
    assert.deepEqual(videoClipDurations(model), Array.from({ length: 12 }, (_, i) => i + 4));
    assert.equal(exactVideoClipSeconds(15, model), 15);
    for (const seconds of [1, 3, 16, 4.5]) assert.throws(() => exactVideoClipSeconds(seconds, model), VideoDurationError);
    assert.throws(() => assertVideoPlanDurations([{ shots: [{ durationSeconds: 3 }] }], model), /不支持 3 秒/);
  }
  assert.deepEqual(videoClipDurations('seedance-2.5'), Array.from({ length: 27 }, (_, i) => i + 4));
  assert.equal(exactVideoClipSeconds(30, 'seedance-2.5'), 30);
  assert.throws(() => exactVideoClipSeconds(31, 'seedance-2.5'), VideoDurationError);
  for (const seconds of [5, 15, 30, 45, 60, 120, 180]) assert.doesNotThrow(() => assertVideoTargetDuration(seconds, 'seedance-2.0-mini'));
  const prompt = JSON.parse(originalPrompt('storyboard', {
    productBrief: { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: [] },
    creativeMethod: { hookPattern: 'Question', pacing: 'Quick', demonstration: 'Close-up', conversion: 'Details', reusableTechniques: ['Question'], avoidCopying: ['New scene'] },
    durationSeconds: 15, videoGenerationModel: 'seedance-2.0-mini',
  }).userPrompt);
  assert.deepEqual(prompt.videoGeneration.allowedShotDurations, [4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.ok(prompt.videoGeneration.allowedShotDurations.includes(prompt.requiredOutput.shots[0].durationSeconds));
});

test('creative prompt receives exact model durations instead of the old 4/8/12 instruction', () => {
  const result = originalPrompt('storyboard', {
    productBrief: { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: ['10000000-0000-0000-0000-000000000001'] },
    creativeMethod: { hookPattern: 'Question', pacing: 'Quick', demonstration: 'Close-up', conversion: 'Details', reusableTechniques: ['Question'], avoidCopying: ['New scene'] },
    durationSeconds: 5, videoGenerationModel: 'minimax-h3',
  });
  const prompt = JSON.parse(result.userPrompt);
  assert.equal(prompt.requiredOutput.shots[0].durationSeconds, 5);
  assert.deepEqual(prompt.videoGeneration.allowedShotDurations, [4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.match(prompt.instructions, /不得向上取整/);
  assert.ok(!prompt.instructions.includes('4/8/12'));
});

test('actual multipart request sends seconds=5 once, not 8', async () => {
  let creates = 0, downloads = 0;
  let form: FormData | undefined;
  let handlerError: unknown;
  await fixture(async (req, res) => {
    try {
      if (req.method === 'POST') {
        creates++;
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        form = await new Request('http://fixture', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
        res.end(JSON.stringify({ id: 'five-seconds', status: 'completed', seconds: '5' }));
      } else { downloads++; req.resume(); res.end(mp4); }
    } catch (error) { handlerError = error; res.statusCode = 500; res.end('fixture failure'); }
  }, async input => {
    const result = await generateOriginalClip(input);
    assert.deepEqual(result.bytes, mp4);
  });
  assert.equal(handlerError, undefined);
  assert.equal(form?.get('seconds'), '5');
  assert.equal(form?.get('model'), 'minimax-h3');
  assert.equal(creates, 1); assert.equal(downloads, 1);
});

test('unsupported known model duration is rejected without any HTTP request', async () => {
  let requests = 0;
  await fixture((req, res) => { requests++; req.resume(); res.end('{}'); }, async input => {
    await assert.rejects(() => generateOriginalClip({ ...input, config: { ...input.config, model: 'sora-2' } }), /不支持 5 秒/);
  });
  assert.equal(requests, 0);
});

test('unverified first/last frame constraints fail closed before quoting, submission or polling', async () => {
  let requests=0,submitting=0,submitted=0;
  await fixture((req,res)=>{requests++;req.resume();res.end('{}');},async input=>{
    for(const existingJobId of [undefined,'already-paid-job']) {
      await assert.rejects(()=>generateOriginalClip({...input,existingJobId,
        frameConstraints:{firstFrame:Buffer.from('first'),lastFrame:Buffer.from('last')},
        onSubmitting:()=>{submitting++;},onSubmitted:async()=>{submitted++;},
      }),/未确认首尾帧协议/);
    }
  });
  assert.equal(requests,0);assert.equal(submitting,0);assert.equal(submitted,0);
});

for (const mismatchStage of ['submit', 'poll']) {
  test('duration mismatch at ' + mismatchStage + ' retains job id without a second POST or download', async () => {
    let creates = 0, downloads = 0, saved = '';
    await fixture((req, res) => {
      req.resume();
      if (req.method === 'POST') { creates++; res.end(JSON.stringify({ id: 'saved-eight', status: mismatchStage === 'submit' ? 'completed' : 'queued', seconds: mismatchStage === 'submit' ? 8 : 5 })); }
      else if (req.url?.endsWith('/content')) { downloads++; res.end(mp4); }
      else res.end(JSON.stringify({ id: 'saved-eight', status: 'completed', seconds: 8 }));
    }, async input => {
      await assert.rejects(() => generateOriginalClip({ ...input, onSubmitted: async id => { saved = id; } }), error =>
        error instanceof VideoProviderError && error.code === 'VIDEO_PROVIDER_DURATION_MISMATCH');
    });
    assert.equal(creates, 1); assert.equal(downloads, 0); assert.equal(saved, 'saved-eight');
  });
}

test('upstream rejection of five seconds never falls back to eight', async () => {
  let creates = 0;
  await fixture((req, res) => { creates++; req.resume(); res.statusCode = 400; res.end('unsupported duration'); }, async input => {
    await assert.rejects(() => generateOriginalClip(input), /请求时长为 5 秒.*不会自动改用更长档位/);
  });
  assert.equal(creates, 1);
});
