import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadLocalEnv } from './load-local-env.mjs';
import { speechConfig, synthesizeSpeech, transcribeSpeech } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import { extractSpeechAudio, inspectMedia, mediaTool } from '../apps/server/src/infrastructure/speech-media.ts';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
await loadLocalEnv();
const workspace = process.argv[2] ?? '20000000-0000-0000-0000-000000000001';
const out = resolve('.local/speech-gateway/verification');
await mkdir(out, { recursive: true });
try {
  const config = await speechConfig(workspace);
  assert.equal(new URL(config.baseUrl).hostname, '127.0.0.1', 'Verification only calls the local gateway');
  const endpoint = 'http://127.0.0.1:8001';
  assert.equal((await fetch(endpoint + '/v1/models')).status, 401);
  const headers = { Authorization: 'Bearer ' + config.apiKey, 'Content-Type': 'application/json' };
  assert.equal((await fetch(endpoint + '/v1/audio/speech', { method: 'POST', headers, body: JSON.stringify({ model: config.speechModel, voice: 'invalid', input: '测试' }) })).status, 400);
  const text = '这款保温杯容量五百毫升。每天出门，带上一杯温水。今天的测试价格是九十九元。请以商品页面实际信息为准。';
  const results = [];
  for (const voice of ['zf_001', 'zm_009']) {
    const started = Date.now();
    const bytes = await synthesizeSpeech({ ...config, voice }, text);
    const file = resolve(out, voice + '.wav');
    await writeFile(file, bytes);
    const info = await inspectMedia(file);
    assert.ok(info.streams.some(s => s.codec_type === 'audio'));
    assert.ok(info.duration > 2);
    results.push({ voice, duration: info.duration, elapsedSeconds: (Date.now() - started) / 1000, bytes: bytes.length });
  }
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  const source = resolve(out, 'source-fixture.mp4');
  await mediaTool(ffmpeg, ['-v','error','-y','-f','lavfi','-i','color=c=0x173042:s=360x640:r=24','-i',resolve(out,'zf_001.wav'),'-shortest','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',source]);
  const extracted = await extractSpeechAudio(await readFile(source));
  const started = Date.now();
  const transcript = await transcribeSpeech(config, extracted.buffer, extracted.durationSeconds);
  assert.ok(transcript.segments.length > 0);
  assert.match(transcript.text, /保温|温水|商品/);
  assert.equal((await fetch(endpoint + '/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + config.apiKey }, body: (() => { const body = new FormData(); body.append('file', new Blob(['invalid-audio']), 'bad.mp3'); body.append('model', config.transcriptionModel); return body; })() })).status, 422);
  const report = { checkedAt: new Date().toISOString(), fixture: 'Synthetic video + actual Kokoro narration; no paid model calls', tts: results, asr: { elapsedSeconds: (Date.now()-started)/1000, duration: extracted.durationSeconds, ...transcript }, authentication: 'unauthenticated request rejected', invalidVoice: 'rejected', invalidAudio: 'rejected' };
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally { await closeDatabase(); }
