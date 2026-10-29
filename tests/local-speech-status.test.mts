import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { localSpeechStatus } from '../apps/server/src/infrastructure/speech-diagnostics.ts';
import type { SpeechConfig } from '../apps/server/src/infrastructure/ai-providers/speech.ts';

test('local diagnostics require authenticated, ready models and a valid voice', async () => {
  let ready = true;
  const requests: string[] = [];
  const server = createServer((request, response) => {
    assert.equal(request.headers.authorization, 'Bearer fixture-secret');
    requests.push(request.url!);
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url === '/ready' ? { ready, transcription: ready, speech: ready, busy: false, device: 'cpu' }
      : request.url === '/v1/models' ? { data: [{ id: 'faster-whisper-small' }, { id: 'kokoro-zh' }] }
      : { voices: [{ id: 'zf_001', gender: 'female', language: 'zh' }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const config: SpeechConfig = { configId: '', baseUrl: 'http://127.0.0.1:' + (server.address() as {port:number}).port + '/v1', apiKey: 'fixture-secret', transcriptionModel: 'faster-whisper-small', speechModel: 'kokoro-zh', voice: 'zf_001' };
  try {
    const status = await localSpeechStatus(config);
    assert.equal(status.ready, true);
    assert.equal(status.voices[0].id, 'zf_001');
    await assert.rejects(localSpeechStatus({ ...config, voice: 'alloy' }), /音色/);
    await assert.rejects(localSpeechStatus({ ...config, speechModel: 'missing' }), /未在本地网关注册/);
    ready = false;
    await assert.rejects(localSpeechStatus(config), /尚未就绪/);
    const before = requests.length;
    await assert.rejects(localSpeechStatus({ ...config, baseUrl: 'https://paid-provider.invalid/v1' }), /不是本机/);
    assert.equal(requests.length, before, 'never sends test requests to remote providers');
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
