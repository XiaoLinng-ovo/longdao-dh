import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';

test('full native worker fault injection: real persistence/rendering, zero real AI calls', {
  skip: !process.env.DATABASE_URL, timeout: 600000,
}, async t => {
  const dispose = await billingTestDatabase();
  const storage = getObjectStorage(), objects = new Map<string, Buffer>();
  const requests: { path: string; method: string }[] = [], submissions: any[] = [], results: any[] = [];
  let fault = '', activeShot = 0, activeTask = '', inferenceCalls = 0;
  const jobs = new Map<string, number>();
  const ffmpeg = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args],
    { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 30000 });
  const fixtureDir = await mkdtemp(join(tmpdir(), 'native-worker-mock-'));
  const clipArgs = ['-f', 'lavfi', '-i', 'color=c=green:s=160x240:r=24:d=4', '-f', 'lavfi', '-i',
    'sine=frequency=440:sample_rate=48000:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2'];
  ffmpeg([...clipArgs, join(fixtureDir, 'normal.mp4')]);
  const clip = await readFile(join(fixtureDir, 'normal.mp4'));
  const fragmentedClip = ffmpeg([...clipArgs, '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
  const image = ffmpeg(['-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
  const org = randomUUID(), workspace = randomUUID(), user = randomUUID(), product = randomUUID();
  const picture = randomUUID(), sourceAsset = randomUUID(), sourceVideo = randomUUID(), analysis = randomUUID();
  const brief = { name: 'White cup', facts: ['Cotton'], appearance: 'White cup', prohibitedClaims: '',
    imageAssetIds: [picture], revision: randomUUID() };
  const plan = { title: 'Edited plan', creativeConcept: 'Two distinct scenes', adaptationNotes: 'Original staging', publishCopy: 'Cotton',
    shots: [1, 2].map(index => ({ index, durationSeconds: 4, visual: index === 1 ? 'Product alone on desk' : 'An adult model holding the product',
      videoPrompt: index === 1 ? 'Product alone on desk' : 'An adult model holding the product',
      voiceover: index === 1 ? '先看整体。' : '再看细节。', subtitle: index === 1 ? '整体展示' : '细节展示', sellingPoint: 'Cotton', factIds: [1] })) };
  try {
    t.mock.method(storage, 'isConfigured', () => true);
    t.mock.method(storage, 'ensureBucket', async () => 'fixture');
    t.mock.method(storage, 'headObject', async () => true);
    t.mock.method(storage, 'inspectObject', async (_bucket: string, key: string) =>
      objects.has(key) ? { byteSize: objects.get(key)!.length, mimeType: key.endsWith('.png') ? 'image/png' : 'video/mp4' } : null);
    t.mock.method(storage, 'putObject', async input => {
      const bytes = Buffer.from(input.body); objects.set(input.objectKey, bytes);
      return { bucket: 'fixture', objectKey: input.objectKey, byteSize: bytes.length };
    });
    t.mock.method(storage, 'readObject', async (_bucket: string, key: string) => {
      const bytes = objects.get(key); assert.ok(bytes, 'Missing mock object: ' + key); return Buffer.from(bytes);
    });
    t.mock.method(storage, 'deleteObject', async (_bucket: string, key: string) => objects.delete(key));
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(String(input));
      assert.ok(['ai.longdaoec.com', 'speech.invalid'].includes(url.hostname), 'Unexpected external destination');
      const path = url.pathname, method = init?.method ?? 'GET'; requests.push({ path, method });
      if (path === '/v1/models') return Response.json({ data: fault === 'preflight-ocr' ? [] : [{ id: 'mock-ocr', capability: 'subtitle-ocr' },...(fault==='preflight-asr'?[]:[{id:'mock-asr',capability:'transcription'}])] });
      if (path === '/v1/sub2api/videos/pricing') {
        if (fault === 'quote-rejected') return new Response('', { status: 400 });
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(Object.keys(body).sort(), ['duration_seconds', 'model', 'operation', 'resolution']);
        return Response.json({ ...body, pricing_version: 'offline-fixture' });
      }
      if (path === '/v1/videos' && method === 'POST') {
        const form = init?.body as FormData, prompt = JSON.parse(String(form.get('prompt')));
        assert.equal(form.get('generate_audio'), 'true');
        activeShot = prompt.audio.spokenScript === plan.shots[0].voiceover ? 1 : 2;
        assert.equal(prompt.scene, plan.shots[activeShot - 1].visual);
        assert.equal(prompt.audio.spokenScript, plan.shots[activeShot - 1].voiceover);
        submissions.push({ task: activeTask, shot: activeShot, prompt });
        if (fault === 'submit-rejected') return Response.json({ error: { code: 'invalid_request_error', message: 'Invalid fixture' } }, { status: 400 });
        if (fault === 'submit-uncertain') throw new TypeError('Mock connection lost after dispatch');
        const id = 'offline-job-' + submissions.length; jobs.set(id, activeShot);
        return Response.json({ id, status: 'completed', seconds: fault === 'provider-duration' ? 8 : 4 });
      }
      if (path.startsWith('/v1/videos/')) {
        const id = path.split('/')[3]; activeShot = jobs.get(id)!; assert.ok(activeShot);
        if (path.endsWith('/content')) return new Response(new Uint8Array(fault === 'fragmented-media' ? fragmentedClip : clip), { headers: { 'content-type': 'video/mp4' } });
        return Response.json({ id, status: 'completed', seconds: 4 });
      }
      if (path === '/v1/video/subtitles') {
        if (fault === 'runtime-ocr') return new Response('', { status: 503 });
        return Response.json({ model: 'mock-ocr', segments: fault === 'burned-text'
          ? [{ start: 0.5, end: 2, text: '不应出现的字幕', confidence: 0.99 }] : [] });
      }
      if (path === '/v1/audio/transcriptions') {
        inferenceCalls++;
        const form=init?.body as FormData; assert.equal((form.get('file') as File).type,'audio/wav');
        assert.equal(form.has('prompt'),false); assert.equal(form.get('language'),'zh');
        if (fault === 'cancel-during-asr') await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1", [activeTask]);
        if (fault.startsWith('asr-http-')) return new Response('', { status: Number(fault.split('-').at(-1)) });
        if (fault === 'asr-body-once' && inferenceCalls === 1) return new Response(new ReadableStream({start(controller){controller.error(new TypeError('mock body reset'));}}));
        if (fault === 'journal-body-lost') return new Response(new ReadableStream({start(controller){controller.error(new TypeError('journal mock body reset'));}}));
        if (fault === 'asr-json') return new Response('not-json');
        if (fault === 'asr-timestamps') return Response.json({ segments: [{ start: 3, end: 8, text: '先看整体' }] });
        // Cached recovery does not download the clip again; derive the current shot from its invocation count.
        let current = fault === 'mismatch' ? '先看别处。' : plan.shots[(inferenceCalls - 1) % 2].voiceover;
        if (fault === 'asr-body-once') current=plan.shots[inferenceCalls===2?0:1].voiceover;
        if (fault === 'approved-resume') current=plan.shots[1].voiceover;
        if (fault === 'journal-resume') current=plan.shots[1].voiceover;
        if (fault === 'decimal-erased') current = current.replace('19.9', '199');
        if (fault === 'second-shot-mismatch' && (inferenceCalls === 2 || submissions.filter(s=>s.task===activeTask).length===2)) current = '第二镜头漏读。';
        return Response.json({ language: 'zh', segments: [{ start: 0.2, end: 3.4, text: current,
          avg_logprob: fault === 'low-confidence' ? -5 : -0.1, no_speech_prob: fault === 'low-confidence' ? 0.99 : 0.01 }] });
      }
      if(path.startsWith('/v1/audio/transcriptions/'))return Response.json({status:'succeeded',result:{language:'zh',segments:[{start:.2,end:3.4,text:plan.shots[0].voiceover,avg_logprob:-.1,no_speech_prob:.01}]}});
      throw new Error('Unmocked request forbidden: ' + method + ' ' + path);
    });
    await query("INSERT INTO organizations(id,name) VALUES($1,'Worker fault fixture')", [org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Worker fault fixture')", [workspace, org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Worker fault fixture')", [user, user + '@test.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [user, workspace]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [user]);
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)', [org]);
    for (const [capability, model] of [['storyboard', 'fixture-vision'], ['video_generation', 'seedance-2.0']]) {
      const id = randomUUID(), secret = encryptSecret('offline-only-key');
      await query('INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,$3,$4,$5::jsonb)', [id, org, capability, model, JSON.stringify(secret)]);
      await query('INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,$2,$3)', [org, capability, id]);
      await query('INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret) VALUES($1,1,$2,$3::jsonb)', [id, model, JSON.stringify(secret)]);
    }
    await query("INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,enabled) VALUES('transcription','https://speech.invalid','offline-key','mock-asr',true)");
    objects.set('picture.png', image); objects.set('source.mp4', clip);
    for (const [id, key, type, mime, bytes] of [[picture, 'picture.png', 'image', 'image/png', image], [sourceAsset, 'source.mp4', 'video', 'video/mp4', clip]] as const) {
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,$4,$5,$6,'ready')", [id, workspace, key, type, mime, bytes.length]);
    }
    await query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [product, workspace, brief.name, JSON.stringify({ fissionProductBrief: brief })]);
    await query("INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title,duration_seconds) VALUES($1,$2,$3,$4,'Mock source',8)", [sourceVideo, workspace, product, sourceAsset]);
    const create = async (nativeRecovery=false) => {
      const id = randomUUID();
      const params = { renderMode: 'ai-original', durationSeconds: 8, size: '720x1280', audioMode: 'model-native',
        executionPolicy: ORIGINAL_EXECUTION_POLICY, analysisTaskId: analysis, confirmedStoryboard: plan,...(nativeRecovery?{nativeSpeechRecoveryVersion:1}:{}) };
      const snapshot = { version: 1, source: { videoId: sourceVideo, assetId: sourceAsset, productId: product, reviewStatus: 'approved', bucket: 'fixture', objectKey: 'source.mp4' },
        brief, imageAssetIds: [picture], analysisTaskId: analysis, evidence: { durationSeconds: 8 },
        method: { hookPattern: 'Question', pacing: 'Natural', demonstration: 'Details', conversion: 'Facts', reusableTechniques: ['Close up'], avoidCopying: ['Creator'] } };
      await query("INSERT INTO generation_tasks(id,workspace_id,product_id,video_id,task_type,status,idempotency_key,parameters,input_snapshot,created_by) VALUES($1,$2,$3,$4,'product-video','queued',$5,$6::jsonb,$7::jsonb,$8)",
        [id, workspace, product, sourceVideo, id, JSON.stringify(params), JSON.stringify(snapshot), user]);
      return id;
    };
    const state = async (id: string) => (await query('SELECT status,error_code,output_asset_id,provider_result FROM generation_tasks WHERE id=$1', [id]))!.rows[0];
    const checkpoints = async (id: string) => (await query('SELECT shot_index,provider_job_id,asset_id,continuation_binding FROM fission_original_shots WHERE task_id=$1 ORDER BY shot_index', [id]))!.rows;
    const run = async (id: string, failure = '') => {
      activeTask = id; fault = failure; inferenceCalls = 0;
      const before = submissions.length;
      const outcome = await processGenerationJob({ data: { taskId: id, workspaceId: workspace, jobType: 'product-video' },
        log: async () => undefined, updateProgress: async () => undefined } as never);
      const saved = await state(id);
      results.push({ failure, taskId: id, state: saved.status, error: saved.error_code, newSubmissions: submissions.length - before, asrCalls: inferenceCalls });
      return { outcome, saved };
    };
    const retry = async (id: string) => query("UPDATE generation_tasks SET status='queued',execution_token=NULL,retry_count=retry_count+1 WHERE id=$1 AND status='failed'", [id]);
    await t.test('control: both saved shots reach the model; final output publishes once', async () => {
      const id = await create(), before = submissions.length;
      assert.equal((await run(id)).saved.status, 'succeeded');
      assert.equal(submissions.length - before, 2);
      const output = (await state(id)).output_asset_id; assert.ok(output);
      assert.equal((await checkpoints(id)).length, 2);
      assert.equal((await run(id)).saved.output_asset_id, output);
      assert.equal(submissions.length - before, 2);
      assert.equal((await query('SELECT count(*)::int n FROM generation_versions WHERE task_id=$1', [id]))!.rows[0].n, 1);
    });
    await t.test('ASR response interruption recovers without resubmitting either paid shot',async()=>{
      const id=await create(),before=submissions.length;
      assert.equal((await run(id,'asr-body-once')).saved.status,'succeeded');
      assert.equal(submissions.length-before,2);
      assert.equal(inferenceCalls,3);
      assert.equal((await checkpoints(id)).length,2);
    });
    await t.test('new native recovery journal resumes actual worker after lost recognition without regenerating the paid shot',async()=>{
      const id=await create(true),before=submissions.length;
      const first=await run(id,'journal-body-lost');assert.equal(first.saved.status,'failed');assert.equal(first.saved.error_code,'NATIVE_SPEECH_EXECUTION_UNKNOWN');
      assert.equal(submissions.length-before,1);assert.equal(inferenceCalls,1);assert.equal(first.saved.output_asset_id,null);
      await retry(id);const second=await run(id,'journal-resume');assert.equal(second.saved.status,'succeeded');
      assert.equal(submissions.length-before,2,'only the not-yet-generated second shot is submitted');assert.equal(inferenceCalls,1,'first shot queries old recognition, second shot recognizes once');
      const records=(await query('SELECT status FROM native_speech_recovery_requests WHERE task_id=$1',[id]))!.rows;assert.equal(records.length,2);assert.ok(records.every(row=>row.status==='succeeded'));
    });
    const metadata=async(id:string)=>(await query('SELECT metadata FROM assets WHERE id=(SELECT output_asset_id FROM generation_tasks WHERE id=$1)',[id]))!.rows[0].metadata;
    const legacyCopy=async(id:string)=>{
      const next=await create();
      await query('UPDATE generation_tasks SET provider_result=(SELECT provider_result FROM generation_tasks WHERE id=$1) WHERE id=$2',[id,next]);
      await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint,continuation_binding,enterprise_config_id,enterprise_config_revision) SELECT workspace_id,$2,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint,continuation_binding,enterprise_config_id,enterprise_config_revision FROM fission_original_shots WHERE task_id=$1',[id,next]);
      return next;
    };
    await t.test('legacy disputed receipts resume without approval or duplicate generation',async()=>{
      const original=await create(),before=submissions.length;
      assert.equal((await run(original,'mismatch')).saved.status,'succeeded');
      const id=await legacyCopy(original);
      const {saved}=await run(id,'mismatch');
      assert.equal(saved.status,'succeeded');assert.equal(submissions.length-before,2);assert.equal(inferenceCalls,0);
      const output=await metadata(id);
      assert.equal(output.nativeScriptValidation,'warning');
      assert.ok(output.nativeCheckWarnings.some((w:any)=>w.code==='ORIGINAL_NATIVE_SCRIPT_MISMATCH'));
      assert.equal(output.subtitleTiming,'saved-text');
      assert.equal(output.timeline[0].savedCaptions.map((c:any)=>c.voiceover).join(''),plan.shots[0].subtitle||plan.shots[0].voiceover);
    });
    await t.test('explicit recheck invalidates only recognition while preserving paid clips',async()=>{
      const original=await create(),before=submissions.length;
      assert.equal((await run(original,'mismatch')).saved.status,'succeeded');
      const id=await legacyCopy(original),asset=(await checkpoints(id))[0].asset_id;
      await query("UPDATE assets SET metadata=metadata-'nativeTranscriptReceipt' WHERE id=$1",[asset]);
      assert.equal((await run(id)).saved.status,'succeeded');
      assert.equal(submissions.length-before,2);assert.equal(inferenceCalls,1);
    });
    await t.test('competing worker deliveries claim a task only once', async () => {
      const id = await create(), before = submissions.length;
      await Promise.all([run(id), run(id)]);
      assert.equal((await state(id)).status, 'succeeded');
      assert.equal(submissions.length - before, 2);
      assert.equal((await query('SELECT count(*)::int n FROM generation_versions WHERE task_id=$1', [id]))!.rows[0].n, 1);
    });
    for(const failure of ['asr-http-429','asr-http-422','asr-http-503','asr-json','asr-timestamps','mismatch','low-confidence','second-shot-mismatch']){
      await t.test(failure+': optional recognition warning still publishes both shots',async()=>{
        const id=await create(),before=submissions.length;
        const {saved}=await run(id,failure);
        assert.equal(saved.status,'succeeded');assert.ok(saved.output_asset_id);
        assert.equal((await checkpoints(id)).length,2);assert.equal(submissions.length-before,2);
        const output=await metadata(id);
        assert.equal(output.nativeScriptValidation,'warning');
        assert.ok(output.nativeCheckWarnings.length>0);
        assert.equal(output.timeline[0].savedCaptions.map((c:any)=>c.voiceover).join(''),plan.shots[0].subtitle||plan.shots[0].voiceover);
      });
    }
    await t.test('critical value differences remain visible but no longer veto delivery',async()=>{
      const previous=plan.shots[0].voiceover;plan.shots[0].voiceover='售价19.9元。';
      try{
        const id=await create();assert.equal((await run(id,'decimal-erased')).saved.status,'succeeded');
        assert.equal((await metadata(id)).nativeScriptValidation,'warning');
        const receipt=(await query('SELECT metadata FROM assets WHERE id=$1',[(await checkpoints(id))[0].asset_id]))!.rows[0].metadata.nativeTranscriptReceipt;
        assert.equal(receipt.expectedText,'售价19.9元。');assert.match(receipt.transcript.text,/199/);
      }finally{plan.shots[0].voiceover=previous;}
    });
    await t.test('quote and explicit submission rejections do not leave ambiguous paid checkpoints', async () => {
      for (const failure of ['quote-rejected', 'submit-rejected']) {
        const id = await create(), before = submissions.length;
        assert.equal((await run(id, failure)).saved.status, 'failed');
        assert.deepEqual(await checkpoints(id), []);
        assert.equal(submissions.length - before, failure === 'quote-rejected' ? 0 : 1);
      }
    });
    await t.test('OCR/ASR capability checks no longer veto paid video execution',async()=>{
      for(const failure of ['preflight-ocr','runtime-ocr','burned-text','preflight-asr']){
        const id=await create(),before=submissions.length;
        const {saved}=await run(id,failure);assert.equal(saved.status,'succeeded');
        assert.equal(submissions.length-before,2);
        if(failure==='runtime-ocr'||failure==='burned-text')assert.ok((await metadata(id)).nativeCheckWarnings.some((w:any)=>w.stage==='text-inspection'));
      }
    });
    await t.test('missing speech configuration still permits native delivery',async()=>{
      await query("UPDATE platform_ai_capabilities SET enabled=false WHERE capability='transcription'");
      try{
        const id=await create();assert.equal((await run(id)).saved.status,'succeeded');
        assert.equal((await metadata(id)).nativeScriptValidation,'warning');
        assert.equal(inferenceCalls,0);
      }finally{await query("UPDATE platform_ai_capabilities SET enabled=true WHERE capability='transcription'");}
    });
    await t.test('uncertain submission never auto-resubmits on recovery', async () => {
      const id = await create(), before = submissions.length;
      assert.equal((await run(id, 'submit-uncertain')).saved.status, 'failed');
      const rows = await checkpoints(id); assert.equal(rows.length, 1); assert.equal(rows[0].provider_job_id, null);
      await retry(id); assert.equal((await run(id)).saved.error_code, 'VIDEO_SUBMISSION_UNCERTAIN');
      assert.equal(submissions.length - before, 1);
    });
    await t.test('provider-reported duration mismatch keeps job id without publishing', async () => {
      const id = await create();
      assert.equal((await run(id, 'provider-duration')).saved.error_code, 'VIDEO_PROVIDER_DURATION_MISMATCH');
      const rows = await checkpoints(id); assert.ok(rows[0].provider_job_id); assert.equal(rows[0].asset_id, null);
    });
    await t.test('fragmented-media timestamp anomaly is distinguished from script failure', async () => {
      const id = await create();
      assert.equal((await run(id, 'fragmented-media')).saved.error_code, 'ORIGINAL_NATIVE_TIMESTAMPS_INVALID');
      assert.ok((await checkpoints(id))[0].asset_id);
    });
    await t.test('explicit cancellation during ASR never publishes or becomes success', async () => {
      const id = await create();
      const { saved } = await run(id, 'cancel-during-asr'); assert.equal(saved.status, 'cancelled');
      assert.equal(saved.output_asset_id, null); assert.equal((await checkpoints(id)).length, 1);
    });
    const reportDir = new URL('../artifacts/native-worker-mock-diagnosis/', import.meta.url);
    await mkdir(reportDir, { recursive: true });
    await writeFile(new URL('report.json', reportDir), JSON.stringify({
      mode: 'mock-only', realModelCalls: 0, database: 'disposable', ffmpeg: 'real',
      generatedAudio: 'synthetic sine fixture; pronunciation and emotion are not assessed',
      results, submissions: submissions.map(({ task, shot }) => ({ task, shot })), requests,
    }, null, 2));
    assert.ok(!requests.some(r => r.path === '/v1/audio/speech'), 'Native mode must never call TTS');
    assert.ok(!requests.some(r => r.path === '/v1/chat/completions'), 'Confirmed edits must not regenerate a hidden script');
  } finally { t.mock.restoreAll(); await rm(fixtureDir, { recursive: true, force: true }); await dispose(); }
});
