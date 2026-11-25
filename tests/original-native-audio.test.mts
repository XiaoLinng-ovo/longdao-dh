import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { compileSavedStoryboard, nativeAudioDirection, assertNativeTranscript, ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import { originalShotPrompt } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { originalShotIdentity, videoExecutionFingerprint } from '../apps/server/src/modules/original-shot-service.ts';
import { videoRequestSpec } from '../apps/server/src/infrastructure/ai-providers/video-request.ts';
import { SpeechProviderError } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import { remixSubtitles } from '../apps/server/src/infrastructure/source-remix.ts';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import type { OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { withTaskAccess } from '../apps/server/src/infrastructure/task-access-context.ts';

const brief = { name: '毛衣', facts: ['圆领条纹'], appearance: '保持条纹与颜色', prohibitedClaims: '', imageAssetIds: [] };
const shot = { index: 1, durationSeconds: 4, visual: '模特穿着毛衣自然转身', videoPrompt: '旧提示词：隐藏支撑，禁止人物', voiceover: '看这件圆领条纹毛衣。', subtitle: '模特上身展示', sellingPoint: '圆领条纹', factIds: [1], camera: '半身缓推', transition: '正常切镜', soundEffect: '轻微衣料声' };
const plan: OriginalPlan = { title: '修改后脚本', creativeConcept: '真实上身', adaptationNotes: '独立镜头', publishCopy: '圆领条纹', performanceDirection: '自然亲切，强调圆领，句末稍停顿', musicSuggestion: '轻柔背景音乐，不盖过人声', shots: [shot] };
const config = { configId: 'fixture', baseUrl: 'https://ai.longdaoec.com/v1', apiKey: 'fixture-not-a-real-key', model: 'seedance-2.0-mini', size: '720x1280' as const, durationSeconds: 4 };
const direction = nativeAudioDirection(plan);
const native = { ...config, audioMode: 'model-native' as const, executionPolicy: ORIGINAL_EXECUTION_POLICY, nativeAudio: direction };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('saved storyboard is immutable and compiles visible edits for every variant', () => {
  const source = { variants: [plan, { ...plan, shots: [{ ...shot, visual: '第二版模特坐姿' }] }] };
  const before = structuredClone(source), compiled = compileSavedStoryboard(source);
  assert.deepEqual(source, before);
  assert.equal(compiled.variants[0].shots[0].videoPrompt, shot.visual);
  assert.equal(compiled.variants[1].shots[0].videoPrompt, '第二版模特坐姿');
  assert.equal(compiled.variants[0].shots[0].voiceover, shot.voiceover);
  assert.equal(compiled.variants[0].performanceDirection, plan.performanceDirection);
  assert.equal(compiled.variants[0].shots[0].subtitle, shot.subtitle);
});

test('native prompt uses edited visuals, exact speech and performance instead of stale hidden text', () => {
  const prompt = JSON.parse(originalShotPrompt(shot, brief, false, direction));
  assert.equal(prompt.scene, shot.visual);
  assert.equal(prompt.audio.spokenScript, shot.voiceover);
  assert.match(prompt.audio.performanceDirection, /warm and expressive/);
  assert.notEqual(prompt.audio.performanceDirection, plan.performanceDirection);
  assert.match(prompt.audio.musicSuggestion, /instrumental background music/);
  assert.equal(prompt.audio.soundEffect, shot.soundEffect);
  assert.equal(prompt.camera, shot.camera);
  assert.match(prompt.transition, /current scene/);
  assert.doesNotMatch(JSON.stringify(prompt), /隐藏支撑，禁止人物/);
  assert.match(prompt.instruction, /Speak only spokenScript verbatim/);
  assert.match(prompt.instruction, /natural expressive delivery/);
  const silent = JSON.parse(originalShotPrompt(shot, brief, false, { ...direction, voiceover: false, soundEffects: false }));
  assert.equal(silent.audio.spokenScript, '');
  assert.equal(silent.audio.musicSuggestion, '');
  assert.equal(silent.audio.soundEffect, '');
  assert.match(silent.audio.restrictions, /No speech/);
  assert.match(silent.audio.background, /No music/);
  assert.equal(JSON.parse(originalShotPrompt(shot, brief, false)).scene, shot.videoPrompt);
});

test('native audio is opt-in, fails closed for unsupported providers, and isolates paid identities', () => {
  assert.equal(videoRequestSpec(config)?.generateAudio, false);
  assert.equal(videoRequestSpec(native)?.generateAudio, true);
  assert.throws(() => videoRequestSpec({ ...native, baseUrl: 'https://unverified.example/v1' }), { code: 'VIDEO_NATIVE_AUDIO_UNSUPPORTED' });
  const legacy = originalShotIdentity({ shot, brief, config });
  const oldHash = hash({ shot, brief, model: config.model, configId: config.configId, size: config.size });
  assert.equal(legacy.legacyHash, oldHash);
  assert.equal(legacy.hash, hash({ legacyHash: oldHash, durationPolicy: 'exact-v1', requestedSeconds: 4 }));
  const nativeId = originalShotIdentity({ shot, brief, config: native });
  assert.notEqual(nativeId.hash, legacy.hash);
  assert.notEqual(videoExecutionFingerprint(native), videoExecutionFingerprint(config));
  assert.notEqual(originalShotIdentity({ shot, brief, config: { ...native, nativeAudio: { ...direction, performanceDirection: '更有活力' } } }).hash, nativeId.hash);
});

test('native transcript comparison tolerates punctuation but rejects missing, extra or altered speech', () => {
  assert.doesNotThrow(() => assertNativeTranscript('看这件圆领条纹毛衣。', '看这件圆领条纹毛衣！'));
  for (const text of ['', '看毛衣', '看这件圆领条纹毛衣快购买', '看这件低价毛衣']) assert.throws(() => assertNativeTranscript(shot.voiceover, text), { code: 'ORIGINAL_NATIVE_SCRIPT_MISMATCH' });
});

test('saved highlights and ASR captions have separate positions and safe ASS escaping', () => {
  const ass = remixSubtitles([{ voiceover: '口播文字', outputStartSeconds: 0.5, outputEndSeconds: 3 }, { voiceover: '卖点{evil}\\pos(0,0)', outputStartSeconds: 0, outputEndSeconds: 4, placement: 'top' }]);
  assert.match(ass, /0:00:00.50,0:00:03.00/);
  assert.ok(ass.includes('{\\an8}卖点 evil '));
  assert.ok(!ass.includes('{evil}'));
});

test('native generation enables audio while pricing uses only its supported fields without live network', async t => {
  let submissions = 0, quotes = 0, saved = false;
  const mp4 = Buffer.alloc(128); mp4.write('ftyp', 4);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    assert.equal(new URL(url).origin, 'https://ai.longdaoec.com');
    if (path.endsWith('/pricing')) {
      quotes++;
      const parameters = JSON.parse(String(init.body));
      const supported = ['model', 'operation', 'resolution', 'duration_seconds'];
      if (Object.keys(parameters).some(key => !supported.includes(key))) {
        return Response.json({ error: { type: 'invalid_request_error', message: 'Unsupported pricing field' } }, { status: 400 });
      }
      assert.deepEqual(parameters, { model: native.model, operation: 'image-to-video', resolution: '720p', duration_seconds: 4 });
      return Response.json({ ...parameters, pricing_version: 'native-fixture' });
    }
    if (init.method === 'POST') {
      submissions++;
      const form = init.body as FormData;
      assert.equal(form.get('generate_audio'), 'true');
      const prompt = JSON.parse(String(form.get('prompt')));
      assert.equal(prompt.scene, shot.visual); assert.equal(prompt.audio.spokenScript, shot.voiceover);
      return Response.json({ id: 'native-paid', status: 'completed', seconds: 4 });
    }
    assert.ok(saved, 'save provider ID before download');
    if (path.endsWith('/native-paid')) return Response.json({ id: 'native-paid', status: 'completed', seconds: 4 });
    assert.ok(path.endsWith('/native-paid/content'));
    return new Response(mp4);
  });
  const reference = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=', 'base64');
  await generateOriginalClip({ config: native, prompt: originalShotPrompt(shot, brief, false, direction), reference, seconds: 4, onSubmitted: async () => { saved = true; } });
  assert.equal(submissions, 1); assert.equal(quotes, 1);
  await generateOriginalClip({ config: native, prompt: 'must not submit', reference, seconds: 4, existingJobId: 'native-paid', onSubmitted: async () => assert.fail('resumed job must not resubmit') });
  assert.equal(submissions, 1); assert.equal(quotes, 1);
});

test('native renderer preserves generated sound, aligns ASR and stops on invalid upstream output', { timeout: 120000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'longdao-native-audio-'));
  const run = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', ...args], { cwd: dir, windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  try {
    run(['-f', 'lavfi', '-i', 'color=c=green:s=160x240:r=24:d=4', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', 'native.mp4']);
    run(['-i', 'native.mp4', '-map', '0:v:0', '-c', 'copy', '-an', 'silent.mp4']);
    const bytes = await readFile(join(dir, 'native.mp4')), silent = await readFile(join(dir, 'silent.mp4'));
    let calls = 0, asr = 0;
    const generate = async () => { calls++; return { bytes, providerJobId: 'paid-native', generatedAssetId: 'cached-native', generatedSeconds: 4 }; };
    const input = { shots: [shot], size: '160x240', generate, nativeAudio: { model: config.model, transcribe: async (audio: Buffer, duration: number) => {
      asr++; assert.ok(audio.length > 100); assert.equal(duration, 97 / 24);
      return { text: shot.voiceover, segments: [{ start: 0.5, end: 3.5, text: shot.voiceover }] };
    } } };
    await t.test('does not synthesize speech and preserves extracted original PCM samples', async () => {
      const output = await renderOriginalScenes(input);
      assert.equal(calls, 1); assert.equal(asr, 1);
      assert.equal(output.audioSource, 'model-native'); assert.equal(output.voice, 'model-native');
      assert.equal(output.speechModel, config.model); assert.equal(output.nativeScriptValidation, 'passed');
      assert.equal(output.subtitleTiming, 'saved-text');
      assert.equal(output.timeline[0].speechTiming.method, 'model-native-asr');
      assert.equal(output.timeline[0].speechTiming.outputStartSeconds, 0.5);
      assert.equal(output.timeline[0].speechTiming.outputEndSeconds, 3.5);
      assert.equal(output.timeline[0].subtitle, shot.subtitle);
      assert.equal(output.timeline[0].nativeTranscript?.text, shot.voiceover);
      assert.equal(output.timeline[0].nativeTiming?.requestedSeconds, 4);
      assert.equal(output.timeline[0].nativeTiming?.outputSeconds, 97/24);
      run(['-i', 'native.mp4', '-map', '0:a:0', '-vn', '-af', 'aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,apad=whole_len=194000,atrim=end_sample=194000,asetpts=N/SR/TB', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', '-f', 's16le', 'expected.pcm']);
      const expected = createHash('sha256').update(await readFile(join(dir, 'expected.pcm'))).digest('hex');
      assert.equal(output.audioIntegrity.segments[0].pcmSha256, expected);
      await writeFile(join(dir, 'result.mp4'), output.buffer);
    });
    await t.test('missing ASR is a warning and preserves saved captions', async () => {
      const before=calls;
      const output=await renderOriginalScenes({...input,nativeAudio:{model:config.model}});
      assert.equal(calls,before+1);
      assert.equal(output.nativeScriptValidation,'warning');
      assert.equal(output.timeline[0].speechTiming.method,'model-native-estimated');
      assert.equal(output.timeline[0].savedCaptions?.[0].voiceover,shot.subtitle);
    });
    await t.test('v2 renders one saved-text layer and retains exact native PCM', async () => {
      const output=await renderOriginalScenes({...input,size:'360x640',nativeAudio:{...input.nativeAudio,executionPolicy:ORIGINAL_EXECUTION_POLICY,inspectText:async()=>({model:'fixture-ocr',segments:[]})}});
      assert.equal(output.subtitleTiming,'saved-text');
      assert.equal(output.timeline[0].nativeTextInspection?.status,'no-text-detected');
      assert.deepEqual(output.timeline[0].savedCaptions,[{voiceover:shot.subtitle,outputStartSeconds:0,outputEndSeconds:97/24,timeBasis:'shot'}]);
      assert.equal(output.audioIntegrity.segments[0].pcmSha256,createHash('sha256').update(await readFile(join(dir,'expected.pcm'))).digest('hex'));
      await writeFile(join(dir,'saved-text.mp4'),output.buffer);
      run(['-ss','2','-i','saved-text.mp4','-frames:v','1','saved-text.png']);
      const {data,info}=await sharp(await readFile(join(dir,'saved-text.png'))).removeAlpha().raw().toBuffer({resolveWithObject:true});
      let topWhite=0,bottomWhite=0;
      for(let y=0;y<info.height;y++)for(let x=0;x<info.width;x++){
        const offset=(y*info.width+x)*info.channels;
        if(data[offset]>190&&data[offset+1]>190&&data[offset+2]>190){if(y<info.height/2)topWhite++;else bottomWhite++;}
      }
      assert.equal(topWhite,0,'no extra top highlight');assert.ok(bottomWhite>5,'saved bottom caption is visibly rendered');
    });
    await t.test('v2 optional OCR warnings do not stop the next shot', async()=>{
      const missing=await renderOriginalScenes({...input,nativeAudio:{...input.nativeAudio,executionPolicy:ORIGINAL_EXECUTION_POLICY}});
      assert.equal(missing.timeline[0].nativeWarnings?.[0].code,'ORIGINAL_NATIVE_TEXT_CHECK_UNAVAILABLE');
      for(const unavailable of [false,true]){
        const before=calls;
        const output=await renderOriginalScenes({...input,shots:[shot,{...shot,index:2}],nativeAudio:{...input.nativeAudio,executionPolicy:ORIGINAL_EXECUTION_POLICY,
          inspectText:async()=>{if(unavailable)throw new SpeechProviderError('SPEECH_API_UNAVAILABLE','service down','video/subtitles');return {model:'fixture-ocr',segments:[{start:0,end:1,text:'烧录字幕',confidence:0.9}]};}}});
        assert.equal(calls,before+2);
        assert.ok(output.timeline.every(item=>item.nativeWarnings?.some(w=>w.stage==='text-inspection')));
      }
    });
    await t.test('v2 preserves cancellation during OCR and never generates another shot', async () => {
      const stopped=Object.assign(new Error('fixture task stopped'),{code:'TASK_STOPPED'}),before=calls;
      let cancelled=false;
      await assert.rejects(()=>withTaskAccess(async()=>{if(cancelled)throw stopped;},()=>renderOriginalScenes({...input,shots:[shot,{...shot,index:2}],nativeAudio:{...input.nativeAudio,executionPolicy:ORIGINAL_EXECUTION_POLICY,
        inspectText:async()=>{cancelled=true;throw new Error('OCR request interrupted');}}})),error=>error===stopped);
      assert.equal(calls,before+1);
    });
    await t.test('fails without synthetic fallback when provider omits audio', async () => {
      await assert.rejects(() => renderOriginalScenes({ ...input, generate: async () => ({ bytes: silent, providerJobId: 'silent-paid', generatedAssetId: 'silent-cached' }) }), { code: 'ORIGINAL_NATIVE_AUDIO_MISSING' });
    });
    await t.test('altered speech is visible as a warning without regenerating video', async () => {
      const before=calls;
      const output=await renderOriginalScenes({...input,nativeAudio:{model:config.model,transcribe:async()=>({text:'多余的话',segments:[{start:0,end:3,text:'多余的话'}]})}});
      assert.equal(output.nativeScriptValidation,'warning');
      assert.equal(output.timeline[0].nativeWarnings?.[0].code,'ORIGINAL_NATIVE_SCRIPT_MISMATCH');
      assert.equal(output.timeline[0].nativeTranscript?.text,'多余的话');
      assert.equal(output.timeline[0].savedCaptions?.[0].voiceover,shot.subtitle);
      assert.equal(calls,before+1);
    });
    await t.test('recognition timeout degrades but access and persistence errors do not', async()=>{
      const output=await renderOriginalScenes({...input,nativeAudio:{model:config.model,transcribe:async()=>{throw new SpeechProviderError('SPEECH_TIMEOUT','mock timeout');}}});
      assert.equal(output.nativeScriptValidation,'warning');
      assert.equal(output.timeline[0].nativeWarnings?.[0].code,'SPEECH_TIMEOUT');
      const failure=new Error('database unavailable');
      await assert.rejects(()=>renderOriginalScenes({...input,nativeAudio:{model:config.model,transcribe:async()=>{throw failure;}}}),error=>error===failure);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

