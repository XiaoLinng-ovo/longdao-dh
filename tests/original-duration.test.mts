import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { originalClipSeconds, validateOriginalPlan, type OriginalShot } from '../apps/server/src/infrastructure/original-plan.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';

const durations = [5, 15, 30, 45, 60, 120, 180];
const brief = { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: ['10000000-0000-0000-0000-000000000001'] };
const shot = { index: 1, durationSeconds: 4, visual: 'Cup on a desk', videoPrompt: 'Cup rotating on a green desk', voiceover: 'Cup', sellingPoint: '500ml', factIds: [1] };
const plan = { title: 'Cup', creativeConcept: 'Desk scene', adaptationNotes: 'New scene and script', shots: [shot] };
function shotsFor(seconds: number): OriginalShot[] {
  return Array.from({ length: Math.ceil(seconds / 12) }, (_, index) => ({ ...shot, index: index + 1, durationSeconds: Math.min(12, seconds - index * 12) }));
}

test('all presets support exact storyboard sums without rounding provider clip durations', () => {
  for (let seconds = 1; seconds <= 12; seconds++) {
    assert.equal(originalClipSeconds(seconds), seconds);
    assert.equal(validateOriginalPlan({ ...plan, shots: [{ ...shot, durationSeconds: seconds }] }, brief).shots[0].durationSeconds, seconds);
  }
  for (const seconds of durations) {
    const result = validateOriginalPlan({ ...plan, shots: shotsFor(seconds) }, brief, '', [], seconds);
    assert.equal(result.shots.reduce((sum, s) => sum + s.durationSeconds, 0), seconds);
    assert.throws(() => validateOriginalPlan({ ...plan, shots: [shot] }, brief, '', [], seconds), /分镜总时长/);
  }
  for (const seconds of [0, 13, 4.5, NaN]) {
    assert.throws(() => originalClipSeconds(seconds), /时长/);
    assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...shot, durationSeconds: seconds }] }, brief), /时长/);
  }
  assert.throws(() => validateOriginalPlan({ ...plan, shots: shotsFor(181) }, brief), /180/);
  assert.throws(() => validateOriginalPlan({ ...plan, shots: Array.from({ length: 46 }, () => shot) }, brief), /45/);
});

test('real FFmpeg renders every preset with aligned timelines using only local speech and generated fixtures', { timeout: 180000 }, async () => {
  const ffmpeg = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args], { maxBuffer: 4 * 1024 * 1024, windowsHide: true, timeout: 30000 });
  const wav = ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-ar', '24000', '-f', 'wav', 'pipe:1']);
  const clipDurations = new Set([...durations.flatMap(seconds => shotsFor(seconds).map(s => s.durationSeconds)), 8]);
  const clips = new Map([...clipDurations].map(seconds => [seconds, ffmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=24:d=' + seconds, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'])]));
  let speechCalls = 0;
  const mock = createServer(async (req, res) => {
    for await (const _ of req) { /* Consume the local fixture request. */ }
    if (req.url !== '/v1/audio/speech') { res.statusCode = 404; res.end(); return; }
    speechCalls++; res.setHeader('content-type', 'audio/wav'); res.end(wav);
  });
  await new Promise<void>(resolve => mock.listen(0, '127.0.0.1', resolve));
  const speech = { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (mock.address() as { port: number }).port, apiKey: 'fixture', transcriptionModel: 'fixture', speechModel: 'fixture', voice: 'fixture' };
  try {
    for (const seconds of durations) {
      const shots = shotsFor(seconds);
      const output = await renderOriginalScenes({ shots, size: '64x64', durationSeconds: seconds, speech, generate: async (s, index) => ({ bytes: clips.get(originalClipSeconds(s.durationSeconds))!, providerJobId: 'local-' + index, generatedAssetId: 'local-' + index }) });
      assert.ok(Math.abs(output.durationSeconds - seconds) < 1, seconds + ' seconds output duration');
      assert.equal(output.timeline[0].outputStartSeconds, 0);
      assert.equal(output.timeline.at(-1)!.outputEndSeconds, seconds);
      assert.equal(output.timeline.length, shots.length);
      assert.equal(output.timeline.reduce((sum, item) => sum + item.providerDurationSeconds, 0), seconds);
      assert.ok(output.buffer.length > 1000);
    }
    assert.equal(speechCalls, durations.reduce((sum, seconds) => sum + shotsFor(seconds).length, 0));
    await assert.rejects(() => renderOriginalScenes({ shots: [{ ...shot, durationSeconds: 5 }], size: '64x64', durationSeconds: 5, speech,
      generate: async () => ({ bytes: clips.get(8)!, providerJobId: 'wrong-eight', generatedAssetId: 'wrong-eight' }) }), /请求 5 秒，实际 8 秒/);
    const legacy = await renderOriginalScenes({ shots: [{ ...shot, durationSeconds: 5 }], size: '64x64', durationSeconds: 5, speech,
      generate: async () => ({ bytes: clips.get(8)!, providerJobId: 'already-paid-eight', generatedAssetId: 'legacy', generatedSeconds: 8 }) });
    assert.equal(legacy.timeline[0].providerDurationSeconds, 8);
    assert.ok(Math.abs(legacy.durationSeconds - 5) < 0.5);
  } finally {
    await new Promise<void>(resolve => mock.close(() => resolve()));
  }
});
