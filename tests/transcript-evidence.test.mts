import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mediaTool } from '../apps/server/src/infrastructure/speech-media.ts';
import { collectTranscriptEvidence } from '../apps/server/src/infrastructure/transcript-evidence.ts';
import type { SpeechConfig } from '../apps/server/src/infrastructure/ai-providers/speech.ts';

type Track = { language: string; text: string; zeroLength?: boolean };

async function fixture(tracks: Track[] = [], audio = false) {
  const directory = await mkdtemp(join(tmpdir(), 'longdao-subtitle-test-'));
  try {
    const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=10:d=2'];
    if (audio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:duration=2');
    for (const [i, track] of tracks.entries()) {
      const path = join(directory, i + '.srt');
      await writeFile(path, '1\n00:00:00,200 --> ' + (track.zeroLength ? '00:00:00,200' : '00:00:01,600') + '\n' + track.text + '\n', 'utf8');
      args.push('-i', path);
    }
    args.push('-map', '0:v');
    if (audio) args.push('-map', '1:a');
    for (const [i, track] of tracks.entries()) {
      args.push('-map', (i + (audio ? 2 : 1)) + ':0', '-metadata:s:s:' + i, 'language=' + track.language);
    }
    const output = join(directory, 'source.mkv');
    args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'srt', output);
    await mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', args);
    return await readFile(output);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('ASR is the only source even when embedded subtitles disagree', async () => {
  let failAsr = false, asrCalls = 0, subtitleCalls = 0;
  const server = createServer(async (req, res) => {
    for await (const chunk of req) { void chunk; }
    if (req.url !== '/v1/audio/transcriptions') {
      subtitleCalls++; res.writeHead(500).end('Only ASR is permitted'); return;
    }
    asrCalls++;
    if (failAsr) { res.writeHead(422).end(); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ segments: [{ start: 0.2, end: 1.6, text: '口播价格十九元' }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const config: SpeechConfig = { configId: '', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port, apiKey: 'fixture', transcriptionModel: 'fixture', speechModel: 'fixture', voice: 'fixture' };
  try {
    const source = await fixture([{ language: 'zho', text: '字幕价格九十九元' }], true);
    const evidence = await collectTranscriptEvidence(source, 2.1, config);
    assert.equal(asrCalls, 1); assert.equal(subtitleCalls, 0);
    assert.equal(evidence.audioAnalyzed, true);
    assert.equal(evidence.transcriptSource, 'asr');
    assert.equal(evidence.transcriptReviewRequired, true);
    assert.equal(evidence.transcript.text, '口播价格十九元');
    assert.deepEqual(evidence.asrTranscript, evidence.transcript);
    assert.equal('subtitleEvidence' in evidence, false);
    assert.equal('subtitleError' in evidence, false);
    assert.equal('comparison' in evidence, false);
    failAsr = true;
    await assert.rejects(() => collectTranscriptEvidence(source, 2.1, config), { code: 'TRANSCRIPT_UNAVAILABLE' });
    assert.equal(asrCalls, 2); assert.equal(subtitleCalls, 0);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('a subtitle-only video fails rather than substituting captions for speech', async () => {
  const config: SpeechConfig = { configId: '', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', transcriptionModel: 'fixture', speechModel: 'fixture', voice: 'fixture' };
  const source = await fixture([{ language: 'zho', text: '请核对商品资料' }]);
  await assert.rejects(() => collectTranscriptEvidence(source, 2, config), (error: any) => {
    assert.equal(error.code, 'TRANSCRIPT_UNAVAILABLE');
    assert.match(error.message, /没有音轨/);
    return true;
  });
});
