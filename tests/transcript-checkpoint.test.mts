import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transcriptBinding, restoreTranscriptCheckpoint } from '../apps/server/src/infrastructure/transcript-checkpoint.ts';

const bytes = Buffer.from('source video');
const config = { configId: 'speech-1', baseUrl: 'http://localhost:8000', apiKey: 'test-key', transcriptionModel: 'asr-1', speechModel: 'tts-1', voice: 'voice-1' };
const binding = transcriptBinding(bytes, 'video-1', 'asset-1', 3, config);
const checkpoint = { binding, transcript: { model: 'asr-1', segments: [{ start: 0, end: 2, text: 'original speech' }] } };

test('restores a validated transcript only for the same source and ASR configuration', () => {
  assert.deepEqual(restoreTranscriptCheckpoint(checkpoint, binding, 3), {
    model: 'asr-1', text: 'original speech', segments: checkpoint.transcript.segments,
  });
  const changes = [
    transcriptBinding(Buffer.from('changed video'), 'video-1', 'asset-1', 3, config),
    transcriptBinding(bytes, 'video-2', 'asset-1', 3, config),
    transcriptBinding(bytes, 'video-1', 'asset-2', 3, config),
    transcriptBinding(bytes, 'video-1', 'asset-1', 4, config),
    ...Object.entries({ configId: 'speech-2', baseUrl: 'http://localhost:8001', apiKey: 'changed-key', transcriptionModel: 'asr-2' })
      .map(([key, value]) => transcriptBinding(bytes, 'video-1', 'asset-1', 3, { ...config, [key]: value })),
  ];
  for (const changed of changes) assert.equal(restoreTranscriptCheckpoint(checkpoint, changed, 3), null);
  assert.equal(transcriptBinding(bytes, 'video-1', 'asset-1', 3, { ...config, speechModel: 'tts-2', voice: 'voice-2' }), binding);
  assert.ok(!binding.includes(config.apiKey));
});

test('ignores malformed and out-of-range transcript checkpoints', () => {
  for (const value of [null, {}, { binding }, { ...checkpoint, transcript: { segments: [] } },
    { ...checkpoint, transcript: { segments: [{ start: 0, end: 99, text: 'invalid duration' }] } },
    { ...checkpoint, transcript: { segments: [{ start: 0, end: 1, text: '' }] } }]) {
    assert.equal(restoreTranscriptCheckpoint(value, binding, 3), null);
  }
});
