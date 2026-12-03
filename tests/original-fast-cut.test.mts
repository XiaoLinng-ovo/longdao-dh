import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalPacingBeats, originalPacingPolicy } from '../apps/server/src/infrastructure/original-staging.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { validateDirectorShotPlan } from '../apps/server/src/infrastructure/director-shot-plan.ts';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';

const brief = { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: [] };
const method = { hookPattern: 'Question', pacing: 'Quick', demonstration: 'Details', conversion: 'Show', reusableTechniques: ['Details'], avoidCopying: ['Identity'] };
const parameters = { productBrief: brief, creativeMethod: method, durationSeconds: 8, videoGenerationModel: 'gateway/custom-video' };

test('fast-cut instructions reach actual creation requests without forcing one request per cut', async () => {
  const prompt = originalPrompt('storyboard', parameters), data = JSON.parse(prompt.userPrompt);
  assert.ok(prompt.systemPrompt.includes('短视频不能站桩，禁止慢动作，必须使用干脆利落的连贯动作，每2-3秒必须有景别变化（特写/中景/全景交替）'));
  assert.equal(data.pacingInstruction, originalPacingPolicy);
  assert.deepEqual(data.requiredOutput.shots.map(shot => shot.durationSeconds), [8]);
  assert.deepEqual(data.requiredOutput.storyTimeline.beats.map(beat => beat.range.endSeconds - beat.range.startSeconds), [3, 3, 2]);
  assert.doesNotMatch(data.instructions, /5秒成片须使用一个5秒镜头/);
  assert.doesNotMatch(data.adaptationInstruction, /一个连续主要动作/);
  let requests = 0;
  await generateOriginalPlans({ name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, async generate(request) {
    requests++;
    const sent = JSON.parse(String(request.parameters.userPrompt));
    assert.equal(sent.pacingInstruction, originalPacingPolicy);
    assert.deepEqual(sent.videoGeneration.segmentation.segments.map(segment => segment.durationSeconds), [8]);
    return { status: 'succeeded', outputReferences: { structured: data.requiredOutput } };
  } }, { workspaceId: 'w', taskId: 't', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {}, parameters }, 1,
    [], undefined, undefined, async value => validateOriginalPlan(value, brief, '', [], 8));
  assert.equal(requests, 1);
});

test('an eight-second minimum-slot clip has three executable beats instead of a slow single action', () => {
  const prompt = originalPrompt('storyboard', { ...parameters, videoGenerationModel: 'minimax-h3-max', directorPlanVersion: 1 });
  const data = JSON.parse(prompt.userPrompt), shot = data.requiredOutput.shots[0];
  assert.deepEqual(data.requiredOutput.shots.map(item => item.durationSeconds), [8]);
  assert.deepEqual(shot.shotPlan.actionBeats.map(beat => [beat.start, beat.end]), [[0, 3], [3, 6], [6, 8]]);
  assert.deepEqual(shot.shotPlan.actionBeats.map(beat => beat.action.slice(0, 2)), ['特写', '中景', '全景']);
  assert.equal(shot.shotPlan.cameraPlan.speed, 'moderate');
  assert.doesNotThrow(() => validateDirectorShotPlan(shot.shotPlan, 1));
  for (let seconds = 1; seconds <= 12; seconds++) {
    const beats = originalPacingBeats(seconds);
    assert.ok(beats.length <= 4);assert.equal(beats[0].start, 0);assert.equal(beats.at(-1)!.end, seconds);
    for (const [index, beat] of beats.entries()) {
      assert.ok(beat.end - beat.start <= 3);
      assert.equal(beat.start, index ? beats[index - 1].end : 0);
    }
  }
});

test('two- and three-second clips submit exact seconds to a compatible gateway', async () => {
  const requested: string[] = [], mp4 = Buffer.alloc(128);mp4.write('ftyp', 4);
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const form = await new Request('http://fixture', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
      const seconds = String(form.get('seconds'));requested.push(seconds);
      res.end(JSON.stringify({ id: 'clip-' + seconds, status: 'completed', seconds }));
    } else { req.resume();res.end(mp4); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    for (const seconds of [2, 3]) await generateOriginalClip({
      config: { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
        apiKey: 'fixture', model: 'gateway/custom-video', size: '720x1280', durationSeconds: 8 },
      seconds, prompt: 'Product action', reference: Buffer.from('fixture'), onSubmitted: async () => undefined,
    });
    assert.deepEqual(requested, ['2', '3']);
  } finally { server.closeAllConnections();await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('real FFmpeg assembles 3+3+2 into eight seconds without stretching clips', { timeout: 60000 }, async () => {
  const ffmpeg = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args], { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
  const wav = ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-ar', '24000', '-f', 'wav', 'pipe:1']);
  const clips = new Map([2, 3].map(seconds => [seconds, ffmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=24:d=' + seconds,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'])]));
  const server = createServer(async (req, res) => { for await (const _ of req) { /* Local speech fixture. */ }res.setHeader('content-type', 'audio/wav');res.end(wav); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const shots = [3, 3, 2].map((durationSeconds, index) => ({ index: index + 1, durationSeconds,
      visual: 'White cup', videoPrompt: 'Cup action', voiceover: 'Cup', sellingPoint: '500ml', factIds: [1] }));
    const requested: number[] = [];
    const output = await renderOriginalScenes({ shots, size: '64x64', durationSeconds: 8,
      speech: { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port, apiKey: 'fixture', transcriptionModel: 'fixture', speechModel: 'fixture', voice: 'fixture' },
      generate: async (shot, index) => { requested.push(shot.durationSeconds);return { bytes: clips.get(shot.durationSeconds)!, providerJobId: 'local-' + index, generatedAssetId: 'local-' + index }; },
    });
    assert.deepEqual(requested, [3, 3, 2]);
    assert.deepEqual(output.timeline.map(item => item.providerDurationSeconds), [3, 3, 2]);
    assert.equal(output.timeline.at(-1)!.outputEndSeconds, 8);
    assert.equal(output.assemblyIntegrity.frameCount, 192);
    assert.equal(output.assemblyIntegrity.joins.length, 2);
    assert.equal(output.audioIntegrity.sampleCount, 8 * 48000);
  } finally { server.closeAllConnections();await new Promise<void>(resolve => server.close(() => resolve())); }
});
