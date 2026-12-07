import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalPacingBeats, originalPacingPolicy } from '../apps/server/src/infrastructure/original-staging.ts';
import { buildPromptParameters } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { compileDirectorShotPlan, validateDirectorShotPlan } from '../apps/server/src/infrastructure/director-shot-plan.ts';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';

const brief = { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: [] };
const method = { hookPattern: 'Question', pacing: 'Quick', demonstration: 'Details', conversion: 'Show', reusableTechniques: ['Details'], avoidCopying: ['Identity'] };
const parameters = { productBrief: brief, creativeMethod: method, durationSeconds: 8, videoGenerationModel: 'gateway/custom-video' };

test('flexible pacing reaches creation without forcing cuts or motion', async () => {
  const prompt = originalPrompt('storyboard', parameters), data = JSON.parse(prompt.userPrompt);
  assert.ok(prompt.systemPrompt.includes(originalPacingPolicy));
  assert.doesNotMatch(prompt.systemPrompt, /每2-3秒必须|禁止慢动作|严禁出现纯静态/);
  assert.equal(data.pacingInstruction, originalPacingPolicy);
  assert.deepEqual(data.requiredOutput.shots.map(shot => shot.durationSeconds), [8]);
  assert.deepEqual(data.requiredOutput.storyTimeline.beats.map(beat => beat.range.endSeconds - beat.range.startSeconds), [8]);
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

test('a minimum-slot clip can contain one continuous beat without mandated framing changes', () => {
  const prompt = originalPrompt('storyboard', { ...parameters, videoGenerationModel: 'minimax-h3-max', directorPlanVersion: 1 });
  const data = JSON.parse(prompt.userPrompt), shot = data.requiredOutput.shots[0];
  assert.deepEqual(data.requiredOutput.shots.map(item => item.durationSeconds), [8]);
  assert.deepEqual(shot.shotPlan.actionBeats.map(beat => [beat.start, beat.end]), [[0, 8]]);
  assert.equal(shot.shotPlan.actionBeats.length, 1);
  assert.equal(shot.shotPlan.cameraPlan.speed, 'static');
  assert.doesNotThrow(() => validateDirectorShotPlan(shot.shotPlan, 1));
  for (let seconds = 1; seconds <= 12; seconds++) {
    const beats = originalPacingBeats(seconds);
    assert.equal(beats.length, 1);assert.equal(beats[0].start, 0);assert.equal(beats.at(-1)!.end, seconds);
    for (const [index, beat] of beats.entries()) {
      assert.ok(beat.end > beat.start);
      assert.equal(beat.start, index ? beats[index - 1].end : 0);
    }
  }
});

test('custom creative prompts survive prompt rebuilding, screening, and retries', async () => {
  const custom = { system: '电影感，棚拍冷光', user: '固定机位，长镜头，缓慢展示，不要快剪' };
  const params = { ...parameters, renderMode: 'ai-original', creativePolicyVersion: 1, systemPrompt: custom.system, userPrompt: custom.user };
  const built = buildPromptParameters({ taskType: 'storyboard', parameters: params }, params);
  assert.deepEqual(built.creativeInstructions, custom);
  let calls = 0;
  const result = await generateOriginalPlans({ name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, async generate(request) {
    const data = JSON.parse(String(request.parameters.userPrompt));
    assert.deepEqual(data.creativeInstructions, custom);
    calls++;
    if (request.taskType === 'creative-screening') return { status: 'succeeded', outputReferences: { structured: {} } };
    if (calls === 2) return { status: 'succeeded', outputReferences: { structured: {} } };
    return { status: 'succeeded', outputReferences: { structured: data.requiredOutput } };
  } }, { workspaceId: 'w', taskId: 't', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {}, parameters: built }, 1);
  assert.equal(result.status, 'succeeded');
  assert.equal(calls, 3);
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

test('real native-audio rendering keeps five internal cuts in one 12-second generation call', { timeout: 60000 }, async () => {
  const draft=JSON.parse(originalPrompt('storyboard',{...parameters,durationSeconds:12,directorPlanVersion:1}).userPrompt).requiredOutput;
  assert.equal(draft.shots.length,1);
  const director=draft.shots[0].shotPlan;
  director.actionBeats=[0,2,4,6,8].map((start,index)=>({start,end:index===4?12:start+2,action:'Action '+index,endState:'State '+index}));
  const compiled=compileDirectorShotPlan(director,brief.facts);
  const shot={...draft.shots[0],...compiled.projection,shotPlan:compiled.plan};
  const clip=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=green:s=64x64:r=24:d=12',
    '-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:15000,maxBuffer:4*1024*1024});
  let requests=0;
  const output=await renderOriginalScenes({shots:[shot],options:{version:1,durationSeconds:12,aspectRatio:'1:1',resolution:'480p',targetPlatform:'general',language:'zh-CN',voiceover:false,soundEffects:false,preserveBrand:false,transitionMode:'cut'},size:'64x64',durationSeconds:12,
    generate:async submitted=>{
      requests++;assert.equal(submitted.durationSeconds,12);assert.equal(submitted.shotPlan?.actionBeats.length,5);
      return {bytes:clip,providerJobId:'local-12',generatedAssetId:'local-12'};
    }});
  assert.equal(requests,1);
  assert.equal(output.timeline.length,1);
  assert.equal(output.assemblyIntegrity.joins.length,0);
  assert.equal(output.assemblyIntegrity.frameCount,288);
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
