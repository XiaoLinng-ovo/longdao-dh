import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { compileSavedStoryboard, nativeAudioDirection, ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import { originalShotPrompt } from '../apps/server/src/infrastructure/original-shot-prompt.ts';

const brief = { name: 'Striped sweater', facts: ['Round collar'], appearance: 'Preserve stripes', prohibitedClaims: '', imageAssetIds: [] };
const common = { durationSeconds: 4, sellingPoint: 'Round collar', factIds: [1], camera: 'Slow close-up', soundEffect: '', videoPrompt: 'STALE_HIDDEN_PROMPT' };
const savedPlan: OriginalPlan = {
  title: 'Edited two-shot storyboard', creativeConcept: 'Product then wearing', adaptationNotes: 'Separate shots', publishCopy: 'Round collar',
  performanceDirection: 'CONTAMINATED_GLOBAL_SCENE: model wears sweater in every scene',
  musicSuggestion: 'CONTAMINATED_GLOBAL_SPEECH: say Buy now',
  shots: [
    { ...common, index: 1, visual: 'Product-only sweater on a table, no people.', voiceover: 'First, see the round collar.', subtitle: 'Saved product caption.', transition: 'NEXT_SCENE_ONLY: cut to a model wearing it' },
    { ...common, index: 2, visual: 'A model wearing the same sweater turns naturally.', voiceover: 'Then, see how it fits.', subtitle: 'Then, see how it fits.', transition: 'End on the model' },
  ],
};
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test('mock native workflow: edited two-shot render and fail-closed checks', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'longdao-native-workflow-mock-'));
  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    networkCalls++;
    throw new Error('Unexpected network call: this workflow must stay offline');
  });
  const run = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', ...args], { cwd: dir, timeout: 120000 });
  try {
    for (const [index, color, frequency] of [[0, 'red', 440], [1, 'blue', 880]] as const) {
      run(['-f', 'lavfi', '-i', `color=c=${color}:s=160x240:r=24:d=4`, '-f', 'lavfi', '-i',
        `sine=frequency=${frequency}:sample_rate=48000:duration=4`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', `native-${index}.mp4`]);
    }
    const clips = await Promise.all([0, 1].map(i => readFile(join(dir, `native-${i}.mp4`))));
    const before = structuredClone(savedPlan);
    const plan = compileSavedStoryboard({ variants: [savedPlan] }).variants[0];
    const direction = nativeAudioDirection(plan);
    assert.deepEqual(savedPlan, before, 'compilation must not change the saved input');
    assert.deepEqual(plan.shots.map(s => s.videoPrompt), plan.shots.map(s => s.visual));

    function harness(failure?: 'ocr' | 'asr') {
      const events: string[] = [];
      const requests: unknown[] = [];
      let active = -1;
      return {
        events, requests,
        input: {
          shots: plan.shots, size: '360x640',
          generate: async (shot: OriginalPlan['shots'][number], index: number) => {
            active = index;
            events.push(`generate:${index + 1}`);
            const prompt = JSON.parse(originalShotPrompt(shot, brief, index > 0, direction));
            assert.equal(prompt.scene, shot.visual);
            assert.equal(prompt.audio.spokenScript, shot.voiceover);
            assert.doesNotMatch(JSON.stringify(prompt), /STALE_HIDDEN_PROMPT|CONTAMINATED_GLOBAL|NEXT_SCENE_ONLY/);
            assert.ok(!JSON.stringify(prompt).includes(plan.shots[1 - index].voiceover), 'other shot speech must not leak');
            requests.push(prompt);
            return { bytes: clips[index], providerJobId: `mock-job-${index + 1}`, generatedAssetId: `mock-asset-${index + 1}`, generatedSeconds: 4 };
          },
          nativeAudio: {
            model: 'seedance-2.0-mini', executionPolicy: ORIGINAL_EXECUTION_POLICY,
            inspectText: async (bytes: Buffer, duration: number) => {
              events.push(`ocr:${active + 1}`);
              assert.equal(digest(bytes), digest(clips[active]));
              assert.ok(duration >= 4 && duration < 4.1);
              return { model: 'mock-ocr', segments: failure === 'ocr' ? [{ start: 0.5, end: 2, text: 'Unwanted burned subtitle', confidence: 0.99 }] : [] };
            },
            transcribe: async (audio: Buffer, duration: number) => {
              events.push(`asr:${active + 1}`);
              assert.ok(audio.length > 1000);
              assert.ok(duration >= 4 && duration < 4.1);
              const text = failure === 'asr' ? 'Unexpected extra advertising words.' : plan.shots[active].voiceover.replace(/[.,]/g, '');
              return { text, segments: [{ start: 0.5, end: 3.5, text }] };
            },
          },
          onStepCompleted: async (step: 'speech' | 'segment') => { events.push(`${step}:${active + 1}`); },
        },
      };
    }

    await t.test('saved edits reach both requests; real render preserves order, captions and native PCM', async () => {
      const mock = harness();
      const output = await renderOriginalScenes(mock.input);
      assert.deepEqual(mock.events, ['generate:1', 'ocr:1', 'asr:1', 'speech:1', 'segment:1', 'generate:2', 'ocr:2', 'asr:2', 'speech:2', 'segment:2']);
      assert.equal(output.audioSource, 'model-native');
      assert.equal(output.nativeScriptValidation, 'passed');
      assert.equal(output.subtitleTiming, 'saved-text');
      assert.equal(output.timeline.length, 2);
      assert.equal(output.audioIntegrity.status, 'verified');
      assert.equal(output.assemblyIntegrity.status, 'verified');
      assert.equal(output.timeline[0].frameTiming.endFrame, output.timeline[1].frameTiming.startFrame);
      assert.equal(output.audioIntegrity.sampleCount, output.assemblyIntegrity.frameCount * 2000);
      let samples = 0;
      for (const [index, item] of output.timeline.entries()) {
        assert.equal(item.visual, plan.shots[index].visual);
        assert.equal(item.voiceover, plan.shots[index].voiceover);
        assert.equal(item.nativeTextInspection?.status, 'no-text-detected');
        assert.equal(item.speechTiming.tempo, 1, 'native audio must not be sped up');
        assert.equal(item.savedCaptions?.length, 1, 'only one saved-text caption layer');
        assert.equal(item.savedCaptions?.[0].voiceover, plan.shots[index].subtitle, 'ASR punctuation must not replace saved wording');
        const segment = output.audioIntegrity.segments[index];
        assert.equal(segment.startSample, samples);
        run(['-i', `native-${index}.mp4`, '-map', '0:a:0', '-vn', '-af',
          `aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,apad=whole_len=${segment.sampleCount},atrim=end_sample=${segment.sampleCount},asetpts=N/SR/TB`,
          '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', '-f', 's16le', `expected-${index}.pcm`]);
        assert.equal(segment.pcmSha256, digest(await readFile(join(dir, `expected-${index}.pcm`))), 'pre-encode PCM must match native source exactly');
        samples += segment.sampleCount;
      }
      await writeFile(join(dir, 'result.mp4'), output.buffer);
      for (const [index, time] of [[0, 2], [1, output.timeline[1].outputStartSeconds + 2]]) {
        run(['-ss', String(time), '-i', 'result.mp4', '-frames:v', '1', `frame-${index}.png`]);
        const { data, info } = await sharp(await readFile(join(dir, `frame-${index}.png`))).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const center = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
        assert.ok(index === 0 ? data[center] > 180 && data[center + 2] < 50 : data[center + 2] > 180 && data[center] < 50, 'shot color/order must survive final assembly');
        let topWhite = 0, bottomWhite = 0;
        for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
          const p = (y * info.width + x) * info.channels;
          if (data[p] > 190 && data[p + 1] > 190 && data[p + 2] > 190) {
            if (y < info.height / 2) topWhite++; else bottomWhite++;
          }
        }
        assert.equal(topWhite, 0, 'no extra top caption');
        assert.ok(bottomWhite > 5, 'saved subtitle must be visibly rendered');
      }
      if (process.env.ORIGINAL_NATIVE_MOCK_OUTPUT) {
        const target = resolve(process.env.ORIGINAL_NATIVE_MOCK_OUTPUT);
        await mkdir(target, { recursive: true });
        await writeFile(join(target, 'mock-result.mp4'), output.buffer);
        await writeFile(join(target, 'mock-report.json'), JSON.stringify({
          scope: 'renderer mock plus real local FFmpeg; not paid model or full worker E2E',
          fixture: 'synthetic color clips and sine tones; ASR/OCR responses mocked',
          executionPolicy: ORIGINAL_EXECUTION_POLICY, events: mock.events, requests: mock.requests,
          timeline: output.timeline, audioIntegrity: output.audioIntegrity, assemblyIntegrity: output.assemblyIntegrity,
          durationSeconds: output.durationSeconds, byteSize: output.byteSize,
          visualSemantics: 'not-assessed', voiceExpressiveness: 'not-assessed',
        }, null, 2));
      }
    });

    await t.test('legacy global caption schedules render as separate cues without changing native audio',async()=>{
      const mock=harness();
      const shots=plan.shots.map((shot,index)=>({...shot,subtitle:index===0
        ?'0—2秒：第一条字幕\n2—4秒：第二条字幕\n来源标签：用户提供的商品卖点'
        :'4—6秒：第三条字幕\n6—8秒：第四条字幕\n4—8秒两条均标：用户提供的商品卖点'}));
      const output=await renderOriginalScenes({...mock.input,shots});
      assert.deepEqual(output.timeline.map(item=>item.savedCaptions?.map(c=>[c.outputStartSeconds,c.outputEndSeconds,c.voiceover])),[
        [[0,2,'第一条字幕'],[2,4,'第二条字幕']],[[0,2,'第三条字幕'],[2,4,'第四条字幕']],
      ]);
      assert.equal(output.audioSource,'model-native');
      assert.equal(output.audioIntegrity.status,'verified');
      assert.ok(output.buffer.length>1000);
      assert.deepEqual(shots.map(s=>s.voiceover),plan.shots.map(s=>s.voiceover));
    });

    for (const failure of ['ocr', 'asr'] as const) await t.test(failure+' warning still renders both shots with saved captions', async () => {
      const mock=harness(failure),output=await renderOriginalScenes(mock.input);
      assert.equal(output.timeline.length,2);
      assert.equal(mock.requests.length,2);
      assert.ok(output.buffer.length>1000);
      assert.ok(output.timeline.every(item=>item.nativeWarnings?.length));
      assert.equal(output.nativeScriptValidation,failure==='asr'?'warning':'passed');
      assert.deepEqual(output.timeline.map(item=>item.savedCaptions?.map(c=>c.voiceover).join('')),plan.shots.map(s=>s.subtitle));
      assert.equal(output.audioIntegrity.status,'verified');
      assert.equal(output.assemblyIntegrity.status,'verified');
    });
    await t.test('missing optional ASR/OCR still completes with saved subtitles', async () => {
      const mock=harness();
      const output=await renderOriginalScenes({...mock.input,nativeAudio:{model:'seedance-2.0-mini',executionPolicy:ORIGINAL_EXECUTION_POLICY}});
      assert.equal(mock.requests.length,2);
      assert.equal(output.nativeScriptValidation,'warning');
      assert.ok(output.timeline.every(item=>item.nativeWarnings?.length===2));
      assert.ok(output.timeline.every(item=>item.savedCaptions?.[0].timeBasis==='shot'));
    });
    assert.equal(networkCalls, 0, 'no paid model, ASR, OCR or TTS HTTP calls');
  } finally {
    t.mock.restoreAll();
    await rm(dir, { recursive: true, force: true });
  }
});
