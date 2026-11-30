import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withRequestDeadline, RequestTimeoutError } from '../apps/server/src/infrastructure/request-deadline.ts';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import { analysisRequestPolicy, referenceTranscriptionTimeout } from '../apps/server/src/infrastructure/ai-providers/analysis-policy.ts';
import { transcribeSpeech, type SpeechConfig } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import { buildGenerationPrompt } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';
import { proofreadTranscript, type ProofreadInput } from '../apps/server/src/skills/transcript-proofread/index.ts';
import { proofreadBinding, restoreProofreadCheckpoint } from '../apps/server/src/skills/transcript-proofread/checkpoint.ts';

const input: ProofreadInput = { workspaceId: 'workspace', taskId: 'first', product: { title: '水杯' },
  transcript: { text: '这个真好用', segments: [{ start: 0, end: 2, text: '这个真好用' }] } };
const generation = (taskType = 'frame-analysis') => ({ workspaceId: 'workspace', taskId: 'task', taskType,
  provider: 'openai-compatible', model: 'fixture', inputReferences: {}, parameters: { workflowVersion: 2 } });

test('analysis budgets avoid nested retries while unrelated creative requests retain their policy', () => {
  assert.deepEqual(analysisRequestPolicy('transcript-proofread'), { timeoutMs: 60000, maxRetries: 0 });
  assert.deepEqual(analysisRequestPolicy('frame-analysis', { workflowVersion: 2 }), { timeoutMs: 180000, maxRetries: 0 });
  assert.equal(analysisRequestPolicy('frame-analysis'), null);
  assert.equal(analysisRequestPolicy('storyboard'), null);
  assert.equal(referenceTranscriptionTimeout(5), 120000);
  assert.equal(referenceTranscriptionTimeout(146), 219000);
  assert.equal(referenceTranscriptionTimeout(600), 300000);
});

test('deadline returns and aborts even when a transport does not settle', async () => {
  let signal: AbortSignal | undefined;
  await assert.rejects(withRequestDeadline(20, async value => { signal = value; return new Promise<never>(() => {}); }), RequestTimeoutError);
  assert.equal(signal?.aborted, true);
  assert.equal(await withRequestDeadline(100, async () => 'ready'), 'ready');
});

for (const phase of ['request', 'response'] as const) {
  test(`analysis times out during ${phase} without retrying a hung transport`, async t => {
    const saved = globalThis.fetch;
    let calls = 0, signal: AbortSignal | undefined;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    globalThis.fetch = (async (_url, init) => {
      calls++; signal = init?.signal ?? undefined;
      if (phase === 'request') return new Promise<Response>(() => {});
      return { status: 200, ok: true, headers: new Headers(), text: () => new Promise<string>(() => {}) } as Response;
    }) as typeof fetch;
    try {
      const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture', timeoutMs: 5000, maxRetries: 5 });
      const resultPromise = provider.generate(generation());
      await Promise.resolve(); await Promise.resolve();
      t.mock.timers.tick(5000);
      const result = await resultPromise;
      assert.equal(result.metadata?.errorCode, 'AI_PROVIDER_TIMEOUT');
      assert.equal(result.metadata?.phase, phase);
      assert.equal(result.metadata?.attempts, 1);
      assert.equal(signal?.aborted, true);
      assert.equal(calls, 1);
    } finally { globalThis.fetch = saved; t.mock.timers.reset(); }
  });
}

test('retryable gateway failures make only one automatic analysis/proofread request', async () => {
  const saved = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response('{"error":{"message":"busy"}}', { status: 503 }); }) as typeof fetch;
  try {
    const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture', maxRetries: 5 });
    for (const type of ['frame-analysis', 'transcript-proofread']) {
      const result = await provider.generate(generation(type));
      assert.equal(result.status, 'failed'); assert.equal(result.metadata?.attempts, 1);
    }
    assert.equal(calls, 2);
  } finally { globalThis.fetch = saved; }
});

test('ASR deadline includes a stalled response body', async () => {
  const saved = globalThis.fetch;
  let signal: AbortSignal | undefined;
  globalThis.fetch = (async (_url, init) => {
    signal = init?.signal ?? undefined;
    return { ok: true, body: new ReadableStream() } as Response;
  }) as typeof fetch;
  const config: SpeechConfig = { configId: 'fixture', baseUrl: 'https://fixture.invalid', apiKey: 'fixture',
    transcriptionModel: 'fixture', speechModel: '', voice: '' };
  try {
    await assert.rejects(transcribeSpeech(config, Buffer.from('audio'), 5, 20), { code: 'SPEECH_TIMEOUT' });
    assert.equal(signal?.aborted, true);
  } finally { globalThis.fetch = saved; }
});

test('proofread checkpoint survives task retry but invalidates changed source, context, model and corrections', async () => {
  const result = await proofreadTranscript(input, { provider: { name: 'fixture', capabilities: { taskTypes: [] },
    generate: async () => ({ status: 'succeeded', outputReferences: { structured: { corrections: [], issues: [] } } }) } });
  const binding = proofreadBinding(input, 'model', 'config', []), checkpoint = { binding, result };
  assert.deepEqual(restoreProofreadCheckpoint(checkpoint, proofreadBinding({ ...input, taskId: 'retry' }, 'model', 'config', []), input), result);
  for (const changed of [{ ...input, workspaceId: 'other' }, { ...input, product: { title: '另一款商品' } },
    { ...input, transcript: { ...input.transcript, segments: [{ start: 0, end: 2, text: '另一段口播' }] } }]) {
    assert.equal(restoreProofreadCheckpoint(checkpoint, proofreadBinding(changed, 'model', 'config', []), changed), null);
  }
  assert.notEqual(proofreadBinding(input, 'other-model', 'config', []), binding);
  assert.notEqual(proofreadBinding(input, 'model', 'config', [{ id: 'memory', productId: 'product', original: '真', corrected: '珍' }]), binding);
  assert.equal(restoreProofreadCheckpoint({ binding, result: { ...result, report: { ...result.report, status: 'partial' } } }, binding, input), null);
  const invalid = structuredClone(checkpoint); invalid.result.transcript.segments[0].end = 3;
  assert.equal(restoreProofreadCheckpoint(invalid, binding, input), null);
});

test('vision prompt keeps timed evidence once without raw ASR duplication or the full correction report', () => {
  const evidence = { analysisBasis: 'video-frames', audioAnalyzed: true, transcript: input.transcript,
    asrTranscript: { text: 'raw-asr-marker', segments: input.transcript.segments },
    transcriptProofread: { status: 'completed', issues: [], corrections: [{ reason: 'correction-report-marker' }] },
    frames: [{ assetId: 'frame', timestampSeconds: 1 }], durationSeconds: 5 };
  const before = structuredClone(evidence);
  const prompt = buildGenerationPrompt({ taskType: 'frame-analysis', parameters: { analysisEvidence: evidence, visualFrames: [{ dataUrl: 'fixture' }] } });
  assert.ok(prompt.userPrompt.includes('这个真好用'));
  assert.ok(prompt.userPrompt.includes('"start": 0'));
  assert.ok(!prompt.userPrompt.includes('raw-asr-marker'));
  assert.ok(!prompt.userPrompt.includes('correction-report-marker'));
  assert.equal(prompt.userPrompt.split('这个真好用').length - 1, 1);
  assert.deepEqual(evidence, before);
});

test('no model means no unnecessary serial web request; model timeout keeps an honest partial report', async () => {
  let lookedUp = false;
  await proofreadTranscript(input, { lookup: async () => { lookedUp = true; return { status: 'verified', items: [] }; } });
  assert.equal(lookedUp, false);
  const result = await proofreadTranscript(input, { provider: { name: 'fixture', capabilities: { taskTypes: [] },
    generate: async () => ({ status: 'failed', metadata: { errorCode: 'AI_PROVIDER_TIMEOUT', errorMessage: '请求超时（60 秒）' } }) } });
  assert.equal(result.report.status, 'partial');
  assert.match(result.report.warning ?? '', /60 秒/);
  assert.deepEqual(result.transcript, input.transcript);
});
