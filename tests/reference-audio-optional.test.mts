import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transcribeSpeech, type SpeechConfig } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import { filterFissionReferenceAudio, validateReferenceAudio, validateReferenceEvidence, visualOnlyReference } from '../apps/server/src/modules/fission-reference.ts';

const base = () => ({ analysisBasis: 'video-frames', audioAnalyzed: true, videoId: 'video', inputAssetId: 'asset',
  durationSeconds: 5, frames: [{ assetId: 'frame', timeSeconds: 1 }] });

for (const code of ['SPEECH_NO_SPEECH', 'SPEECH_TIMEOUT', 'SPEECH_CONNECTION_FAILED', 'SPEECH_NOT_CONFIGURED']) {
  test('optional reference audio remains usable: ' + code, () => {
    const original = { ...base(), transcript: { text: 'untrusted' }, asrTranscript: { text: 'raw' }, noSpeech: true };
    const before = structuredClone(original);
    const evidence = visualOnlyReference(original, code);
    assert.deepEqual(original, before);
    assert.ok(validateReferenceAudio(evidence));
    assert.equal(evidence.noSpeech, undefined);
    assert.equal(evidence.transcript, undefined);
    assert.equal(evidence.asrTranscript, undefined);
    assert.equal(evidence.audioStatus, code === 'SPEECH_NO_SPEECH' ? 'not-detected' : 'unavailable');
    const output = validateReferenceEvidence({ analysisEvidence: evidence, aiStructuredOutput: {
      scene: 'Product display', creativeMethod: { hookPattern: 'Detail', pacing: 'Fast', demonstration: 'Details',
        conversion: 'View', reusableTechniques: ['Close ups'], avoidCopying: ['Room'] },
      shots: [{ visual: 'Product', sellingPoint: 'Details', voiceover: 'Invented speech', sourceStartSeconds: 0, sourceEndSeconds: 5 }],
    } });
    assert.equal((output.output.shots as any[])[0].voiceover, '');
    for (const patch of [{ frames: [] }, { inputAssetId: null }, { durationSeconds: 0 }]) {
      assert.throws(() => validateReferenceAudio({ ...evidence, ...patch }));
    }
  });
}

test('failed proofreading excludes speech without blocking the reference', () => {
  const transcript = { text: 'draft', segments: [{ start: 0, end: 2, text: 'draft' }] };
  const result = filterFissionReferenceAudio({ ...base(), transcript, asrTranscript: transcript,
    transcriptProofread: { status: 'partial', issues: [] } });
  assert.ok(validateReferenceAudio(result));
  assert.equal(result.transcript, undefined);
  assert.deepEqual(result.audioWarning, { code: 'REFERENCE_PROOFREAD_UNAVAILABLE' });
});

test('malformed optional transcript and proofreading timing do not invalidate usable frames', () => {
  const transcript = { text: 'draft', segments: [{ start: 0, end: 2, text: 'draft' }] };
  for (const patch of [{ transcript: {} }, { transcript: { text: 'draft', segments: [{ start: 0, end: 3, text: 'draft' }] } },
    { transcriptProofread: { status: 'completed', issues: [{ index: 9 }] } }]) {
    const result = filterFissionReferenceAudio({ ...base(), transcript, asrTranscript: transcript,
      transcriptProofread: { status: 'completed', issues: [] }, ...patch });
    assert.ok(validateReferenceAudio(result));
    assert.equal(result.transcript, undefined);
  }
});

test('speech provider classifies empty speech without exposing other provider bodies', async () => {
  const saved = globalThis.fetch;
  const config: SpeechConfig = { configId: '', baseUrl: 'http://fixture.invalid', apiKey: 'fixture',
    transcriptionModel: 'fixture', speechModel: '', voice: '' };
  try {
    for (const [detail, code] of [['未检测到可识别口播，请确认原片有清晰人声', 'SPEECH_NO_SPEECH'],
      ['音频无法解码，请检查原视频音轨', 'SPEECH_AUDIO_DECODE_FAILED'],
      ['本地转写支持不超过 10 分钟的音频', 'SPEECH_AUDIO_DURATION_INVALID'],
      ['转写分段超过平台上限，请缩短音频', 'SPEECH_SEGMENT_LIMIT'],
      ['private-provider-body', 'SPEECH_INPUT_INVALID']]) {
      globalThis.fetch = (async () => new Response(JSON.stringify({ detail }), { status: 422 })) as typeof fetch;
      await assert.rejects(transcribeSpeech(config, Buffer.from('fixture'), 5, 1000), (error: any) => {
        assert.equal(error.code, code);
        assert.ok(!error.message.includes('private-provider-body'));
        return true;
      });
    }
  } finally { globalThis.fetch = saved; }
});
