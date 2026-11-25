import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertNativeTranscript,assertNativeRecognitionQuality } from '../apps/server/src/infrastructure/original-execution.ts';
import { OriginalNativeMediaError } from '../apps/server/src/infrastructure/original-native-media.ts';
import { continuationBinding } from '../apps/server/src/infrastructure/original-continuation.ts';
import { assertSubtitleOcrAvailable, SpeechProviderError,transcribeSpeech, validateTranscript } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { defaultRecreationOptions, recreationOptions } from '../apps/server/src/infrastructure/recreation-options.ts';

// Diagnostic characterizations, not permission to accept ambiguous or changed speech.
test('regression: low confidence is uncertain, not a confirmed mismatch or automatic approval',()=>{
  for(const quality of [{avg_logprob:-5},{no_speech_prob:0.99},{compression_ratio:4}]) {
    const transcript=validateTranscript({segments:[{start:0,end:2,text:'完全一致',...quality}]},4);
    assert.throws(()=>assertNativeRecognitionQuality(transcript),{code:'ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN'});
  }
  assert.doesNotThrow(()=>assertNativeTranscript('售价19.9元。','售价19 . 9元！'));
  assert.throws(()=>assertNativeTranscript('售价199元。','售价19 . 9元！'));
  assert.doesNotThrow(()=>assertNativeTranscript('价格5.','价格5。'));
});

test('regression: transient ASR recovery is bounded and never injects the saved script',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>++calls===1?new Response('',{status:503}):Response.json({segments:[{start:0,end:2,text:'恢复成功'}]}));
  assert.equal((await transcribeSpeech(config,Buffer.from('audio'),4)).text,'恢复成功');
  assert.equal(calls,2);
});

test('regression: required ASR is verified before submission',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({data:[{id:'ocr',capability:'subtitle-ocr'}]}));
  await assert.rejects(()=>assertSubtitleOcrAvailable(config,true),{code:'SPEECH_MODEL_UNAVAILABLE'});
});
const config = { baseUrl: 'https://speech.invalid/v1', apiKey: 'offline-fixture', configId: 'fixture',
  transcriptionModel: 'faster-whisper-large-v3-turbo', speechModel: 'kokoro-zh', voice: 'zf_001' };

test('diagnosis: the text gate rejects multiple orthographic forms, not only the reported phrase', async t => {
  for (const [label, expected, actual] of [
    ['number representation', '容量500毫升。', '容量五百毫升。'],
    ['simplified and traditional', '这件针织长袖。', '這件針織長袖。'],
    ['Latin and Chinese brand spelling', '采用AI技术。', '采用诶爱技术。'],
    ['grammatical homophone', '穿得舒适。', '穿的舒适。'],
    ['reported sample', '运动日常，也想穿得合心意。这件男士针织长袖，先看整体，再看细节。',
      '运动日常也想穿的核心衣 这件男士针织长袖 先看整体 再看细节'],
  ]) await t.test(label, () => {
    assert.throws(() => assertNativeTranscript(expected, actual), { code: 'ORIGINAL_NATIVE_SCRIPT_MISMATCH' });
  });
  assert.doesNotThrow(() => assertNativeTranscript('容量５００ML。', '容量500ml!'));
});

test('diagnosis: real factual changes must remain rejected by any future validator', () => {
  for (const [expected, actual] of [
    ['售价199元。', '售价999元。'], ['不含酒精。', '含酒精。'],
    ['仅限成人使用。', '儿童可以使用。'], ['先看整体，再看细节。', '先看整体。'],
  ]) assert.throws(() => assertNativeTranscript(expected, actual), { code: 'ORIGINAL_NATIVE_SCRIPT_MISMATCH' });
});

test('regression: decimals, signs, units and percentages remain meaningful', () => {
  for (const [expected, actual] of [
    ['售价19.9元。', '售价199元。'], ['浓度0.5%。', '浓度05%。'],
    ['温度-5度。', '温度5度。'],
    ['浓度5%。','浓度5。'], ['容量5毫升。','容量5升。'],
    ['售价$199。','售价¥199。'], ['温度5°C。','温度5C。'], ['比例½。','比例12。'],
  ]) assert.throws(() => assertNativeTranscript(expected, actual), {code:'ORIGINAL_NATIVE_SCRIPT_MISMATCH'});
});

test('regression: transcript adapter preserves language and recognition-quality evidence', () => {
  const result = validateTranscript({ language: 'zh', language_probability: 0.99,
    segments: [{ start: 0, end: 2, text: '先看整体', avg_logprob: -1.7, no_speech_prob: 0.6,
      compression_ratio: 2.5, words: [{ word: '整体', start: 1, end: 2, probability: 0.2 }] }] }, 4);
  assert.equal(result.language,'zh'); assert.equal(result.language_probability,0.99);
  assert.equal(result.segments[0].avg_logprob,-1.7); assert.equal(result.segments[0].words?.[0].probability,0.2);
});

test('regression: ASR request pins Chinese without supplying the expected script', async t => {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://speech.invalid/v1/audio/transcriptions');
    const form = init?.body as FormData;
    assert.ok(form instanceof FormData);
    assert.equal(form.get('language'),'zh'); assert.equal(form.get('temperature'),'0'); assert.equal(form.has('prompt'),false);
    assert.equal((form.get('file') as File).type, 'audio/mpeg');
    return Response.json({ language: 'zh', segments: [{ start: 0, end: 2, text: '先看整体', avg_logprob: -2 }] });
  });
  assert.deepEqual(await transcribeSpeech(config, Buffer.from('mock-audio'), 4), {
    language:'zh', text: '先看整体', segments: [{ start: 0, end: 2, text: '先看整体',avg_logprob:-2 }], model: config.transcriptionModel });
  const options = defaultRecreationOptions({ durationSeconds: 8, size: '720x1280' });
  assert.throws(() => recreationOptions({ ...options, language: 'en-US' }), /外语配音/);
});

test('diagnosis: OCR preflight alone accepts a gateway listing no ASR capability', async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(String(url));
    return Response.json({ data: [{ id: 'rapidocr-zh', capability: 'subtitle-ocr' }] });
  });
  await assertSubtitleOcrAvailable(config);
  assert.deepEqual(requests, ['https://speech.invalid/v1/models']);
});

test('regression: ASR HTTP failures retain typed retry eligibility', async t => {
  for (const [status, code] of [[429, 'SPEECH_BUSY'], [422, 'SPEECH_INPUT_INVALID'], [503, 'SPEECH_API_UNAVAILABLE']] as const) {
    await t.test(String(status), async child => {
      child.mock.method(globalThis, 'fetch', async () => new Response('', { status }));
      await assert.rejects(() => transcribeSpeech(config, Buffer.from('mock-audio'), 4), error => {
        assert.ok(error instanceof SpeechProviderError);
        assert.equal(error.retryable,status!==422);
        assert.equal((error as Error & { code: string }).code, code);
        assert.equal(error instanceof HttpError, false);
        assert.equal(error instanceof OriginalNativeMediaError, false);
        return true;
      });
    });
  }
});

test('diagnosis: omitting the continuation binding is not a resumable tail-reference checkpoint', () => {
  const binding = { version: 'tail-reference-v1', mode: 'tail-reference', predecessor: null };
  assert.deepEqual(continuationBinding(binding), binding);
  assert.throws(() => continuationBinding(null), /尾帧接续断点缺失/);
});
