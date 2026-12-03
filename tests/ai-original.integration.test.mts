import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, closeDatabase, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { getQueue, closeQueues } from '../apps/server/src/infrastructure/jobs/queues.ts';
import { closeRedis } from '../apps/server/src/infrastructure/redis.ts';
import { generationJobId } from '../apps/server/src/infrastructure/jobs/generation.ts';
import { originalShot } from '../apps/server/src/modules/original-shot-service.ts';
import { videoConfig } from '../apps/server/src/modules/fission-original.ts';
import { prepareProductReference } from '../apps/server/src/infrastructure/original-renderer.ts';
import { validateProductBrief } from '../apps/server/src/infrastructure/original-plan.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('isolated original pipeline: method -> factual product -> new script -> new AI shots -> voice/subtitles -> review, never source footage', {
  skip: !process.env.DATABASE_URL, timeout: 240000,
}, async () => {
  const dispose=await billingTestDatabase(),previousRedis=process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const workspaceId = randomUUID(), organizationId = randomUUID(), userId = randomUUID(), readerId = randomUUID();
  const videoId = randomUUID(), assetId = randomUUID(), productId = randomUUID(), configId = randomUUID(), imageId = randomUUID();
  const storage = getObjectStorage(), app = buildApp(), queue = getQueue('generation');
  const taskIds: string[] = [];
  let asrCalls = 0, ttsCalls = 0, chatCalls = 0, videoCalls = 0, copied = false, failContentOnce = false, badContentOnce = false;
  let invalidPlan = false, numericStrings = false, malformedOnce = false, fiveSecondFixture = false, invalidMatch = false;
  const providerSeconds: string[] = [];
  let handlerFailure: unknown;
  const ffmpeg = (args: string[], input?: Buffer) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args], { input, maxBuffer: 12 * 1024 * 1024, windowsHide: true, timeout: 30000 });
  const wav = ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.7', '-ar', '24000', '-f', 'wav', 'pipe:1']);
  const green = ffmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=320x240:r=24:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
  const greenFive = ffmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=320x240:r=24:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
  const image = ffmpeg(['-f', 'lavfi', '-i', 'color=c=white:s=128x128', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
  const method = { hookPattern: '提出日常问题', pacing: '快节奏', demonstration: '细节展示', conversion: '查看规格', reusableTechniques: ['先问后展示'], avoidCopying: ['重设人物和场景'] };
  const referenceText = '这是独特的原视频口播千万不要直接复制这段内容';
  const freshShot = { index: 1, durationSeconds: 4, visual: '绿色书桌旁展示白色水杯', videoPrompt: '白色杯身在绿色书桌自然转动，无字幕无口播', voiceover: '桌边备一杯水', sellingPoint: '容量 500ml', factIds: [1] };
  const storyboard = { title: '桌边补水', creativeConcept: '全新办公桌场景', adaptationNotes: '只借鉴提问节奏，重新设计场景和文案', publishCopy: '看看杯子规格', shots: [freshShot] };
  const mock = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(Buffer.from(c)); const raw = Buffer.concat(chunks).toString();
      if (req.url === '/v1/video/subtitles') { res.statusCode = 404; res.end('unsupported'); return; }
      if (req.url === '/v1/audio/transcriptions') { asrCalls++; res.end(JSON.stringify({ segments: [{ start: 0, end: 1.8, text: referenceText }] })); return; }
      if (req.url === '/v1/audio/speech') { ttsCalls++; res.setHeader('content-type', 'audio/wav'); res.end(wav); return; }
      if (req.url === '/v1/videos' && req.method === 'POST') { videoCalls++; assert.ok(raw.includes('input_reference')); assert.ok(raw.includes(fiveSecondFixture ? 'minimax-h3' : 'fixture-video')); providerSeconds.push(raw.match(/name="seconds"\r\n\r\n([0-9]+)/)?.[1] ?? 'missing'); assert.ok(raw.includes('容量 500ml')); assert.ok(!raw.includes(referenceText)); res.end(JSON.stringify({ id: 'original-' + videoCalls, status: 'completed' })); return; }
      if (req.url?.startsWith('/v1/videos/') && req.url.endsWith('/content')) { if (failContentOnce) { failContentOnce = false; res.statusCode = 403; res.end('permission failure'); return; } if (badContentOnce) { badContentOnce = false; const broken = Buffer.alloc(128); broken.write('ftyp', 4); res.end(broken); return; } res.setHeader('content-type', 'video/mp4'); res.end(fiveSecondFixture ? greenFive : green); return; }
      if (req.url?.startsWith('/v1/videos/') && req.method === 'GET') { res.end(JSON.stringify({ id: req.url.split('/').at(-1), status: 'completed' })); return; }
      assert.equal(req.url, '/v1/chat/completions'); chatCalls++;
      const request = JSON.parse(raw), prompt = JSON.stringify(request.messages);
      const isAnalysis = prompt.includes('视频帧') || prompt.includes('sourceStartSeconds');
      let output: unknown;
      if (prompt.includes('电商口播转写核查 Skill')) {
        assert.ok(prompt.includes(referenceText));
        output = { corrections: [], issues: [] };
      } else if (isAnalysis) {
        assert.ok(prompt.includes(referenceText));
        output = { scene: '红蓝色块', person: '无人物', product: '未见真实商品', mood: '明亮', hook: '观察颜色', creativeMethod: method, shots: [{ sourceStartSeconds: '0', sourceEndSeconds: invalidMatch ? '1.8秒' : '1.8', sellingPoint: '未验证商品事实', visual: '红蓝色块' }] };
      } else {
        assert.ok(!prompt.includes(referenceText), 'raw reference speech must never enter creative model');
        assert.ok(prompt.includes('容量 500ml')); assert.ok(prompt.includes('data:image/png;base64,'));
        const content = request.messages.find((m: any) => m.role === 'user').content;
        const creative = JSON.parse(typeof content === 'string' ? content : content.find((part: any) => part.type === 'text').text);
        const candidate = creative.variantIndex === 2
          ? { ...storyboard, title: '通勤补水', creativeConcept: '通勤新场景', shots: [{ ...freshShot, visual: '绿色背包旁的白色水杯', voiceover: '出门带上这只杯' }] }
          : creative.variantIndex > 2 ? { ...storyboard, title: '补水场景' + creative.variantIndex, creativeConcept: '全新场景' + creative.variantIndex, shots: [{ ...freshShot, visual: '白色水杯场景' + creative.variantIndex, voiceover: '看看杯子' + creative.variantIndex }] }
          : { ...storyboard, shots: [{ ...freshShot, durationSeconds: fiveSecondFixture ? 5 : freshShot.durationSeconds, ...(copied ? { voiceover: referenceText, durationSeconds: 8 } : {}) }] };
        if (invalidPlan && creative.variantIndex === 2) candidate.shots[0].videoPrompt = '';
        output = prompt.includes('batch-fission') ? { variants: [candidate] } : candidate;
        if (numericStrings) (output as any).shots = [{ ...freshShot, durationSeconds: '4', factIds: ['1'] }];
        if (malformedOnce) { malformedOnce = false; res.end(JSON.stringify({ choices: [{ message: { content: '{ variants": [] }' } }] })); return; }
      }
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id: 'original-fixture', choices: [{ message: { content: JSON.stringify(output) } }] }));
    } catch (e) { handlerFailure = e; res.statusCode = 500; res.end('fixture failure'); }
  });
  await new Promise<void>(resolve => mock.listen(0, '127.0.0.1', resolve));
  try {
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Fission isolated test']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Fission isolated test']);
      for (const [id, role] of [[userId, 'platform_admin'], [readerId, 'brand_operator']]) {
        await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@verification.invalid', 'Pipeline test']);
        await c.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
      }
      await c.query(`INSERT INTO ai_model_configs(id,workspace_id,name,base_url,api_key,model,is_default)
        VALUES($1,$2,'Fission fixture',$3,'test-key-never-return','vision-fixture',true)`, [configId, workspaceId, `http://127.0.0.1:${(mock.address() as { port: number }).port}`]);
      await c.query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)', [productId, workspaceId, 'Isolated source product']);
      await c.query(`INSERT INTO ai_model_configs(workspace_id,name,base_url,api_key,model,is_default) VALUES($1,'Separate visual fixture',$2,'test-key-never-return','vision-fixture',false)`, [workspaceId, `http://127.0.0.1:${(mock.address() as { port: number }).port}`]);
      await c.query(`INSERT INTO workspace_settings(workspace_id,section,values,updated_by) VALUES($1,'api-credentials',$2::jsonb,$3)`,
        [workspaceId, JSON.stringify({ providers: { unrelated: { enabled: true, publicConfig: { retained: true } } } }), userId]);
    });
    const session = await createSession(userId, workspaceId), reader = await createSession(readerId, workspaceId);
    const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, expected = 200, token = session.token) => {
      const res = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload !== undefined ? { payload } : {}) });
      assert.equal(res.statusCode, expected, url + ' ' + res.body); return res.json().data;
    };
    const settings = { configId, transcriptionModel: 'whisper-fixture', speechModel: 'tts-fixture', voice: 'fixture-voice' };
    await call('PUT', '/api/v1/fission-pipeline/config', settings);
    await call('PUT', '/api/v1/fission-pipeline/config', settings, 403, reader.token);
    await call('PUT', '/api/v1/fission-pipeline/config', { ...settings, configId: randomUUID() }, 400);
    const loaded = await call('GET', '/api/v1/fission-pipeline/config');
    assert.equal(loaded.configId, configId); assert.equal(loaded.canEdit, true);
    assert.ok(!JSON.stringify(loaded).includes('test-key-never-return'));
    assert.equal((await call('GET', '/api/v1/fission-pipeline/config', undefined, 200, reader.token)).canEdit, false);
    const retained = (await query<any>("SELECT values FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials'", [workspaceId]))!.rows[0];
    assert.equal(retained.values.providers.unrelated.publicConfig.retained, true);
    const bytes = ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=24:d=2', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2',
      '-vf', 'drawbox=x=0:y=120:w=320:h=120:color=blue:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
    await storage.ensureBucket();
    await storage.putObject({ objectKey: workspaceId + '/source.mp4', body: bytes, mimeType: 'video/mp4' });
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
      VALUES($1,$2,$3,$4,'video','video/mp4',$5,'ready')`, [assetId, workspaceId, storage.defaultBucket, workspaceId + '/source.mp4', bytes.length]);
    await query(`INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title,review_status)
      VALUES($1,$2,$3,$4,'Pipeline source','pending')`, [videoId, workspaceId, productId, assetId]);
    async function run(type: string, parameters: Record<string, unknown>, token = session.token) {
      const submitted = await call('POST', '/api/v1/generation-tasks', { type, productId, videoId, async: true, idempotencyKey: randomUUID(), parameters }, 201, token);
      taskIds.push(submitted.id);
      let task = submitted;
      for (let i = 0; i < 350; i++) {
        task = await call('GET', `/api/v1/generation-tasks/${submitted.id}`);
        if (['succeeded', 'failed', 'cancelled'].includes(task.status)) break;
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      if (handlerFailure) throw handlerFailure;
      assert.ok(['succeeded', 'failed'].includes(task.status), 'worker did not finish task');
      return task;
    }
    await storage.putObject({ objectKey: workspaceId + '/product.png', body: image, mimeType: 'image/png' });
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,$3,$4,'image','image/png',$5,'ready')`, [imageId, workspaceId, storage.defaultBucket, workspaceId + '/product.png', image.length]);
    const briefInput = { name: '白色水杯', facts: ['容量 500ml'], appearance: '白色圆柱杯身', prohibitedClaims: '不得编造功效', imageAssetIds: [imageId] };
    await call('PUT', `/api/v1/fission-pipeline/products/${productId}`, { ...briefInput, imageAssetIds: [assetId] }, 400);
    const brief = await call('PUT', `/api/v1/fission-pipeline/products/${productId}`, briefInput); assert.ok(brief.revision);
    const initialVideoConfig = await call('GET', '/api/v1/fission-pipeline/video-config');
    assert.equal(initialVideoConfig.durationSeconds, 30);
    assert.equal(initialVideoConfig.configId, '', 'do not choose a video connection implicitly');
    assert.deepEqual(initialVideoConfig.connections.find((c: any) => c.id === configId), { id: configId, name: 'Fission fixture', model: 'vision-fixture' });
    assert.ok(!JSON.stringify(initialVideoConfig).includes('test-key-never-return'));
    for (const durationSeconds of [5, 15, 30, 45, 60, 120, 180]) {
      await call('PUT', '/api/v1/fission-pipeline/video-config', { configId, model: 'fixture-video', size: '720x1280', durationSeconds });
      assert.equal((await call('GET', '/api/v1/fission-pipeline/video-config')).durationSeconds, durationSeconds);
    }
    await call('PUT', '/api/v1/fission-pipeline/video-config', { configId, model: 'fixture-video', size: '720x1280' });
    assert.equal((await call('GET', '/api/v1/fission-pipeline/video-config')).durationSeconds, 30);
    for (const durationSeconds of [0, 4, 6, 24, 100, 181]) await call('PUT', '/api/v1/fission-pipeline/video-config', { configId, model: 'fixture-video', size: '720x1280', durationSeconds }, 400);
    // Existing queued tasks can still read pre-preset durations; new API writes cannot select them.
    const restoreLegacyDuration = () => query("UPDATE workspace_settings SET values=jsonb_set(values,'{providers,fission_video,publicConfig,durationSeconds}','4'::jsonb) WHERE workspace_id=$1 AND section='api-credentials'", [workspaceId]);
    await restoreLegacyDuration();
    await call('PUT', '/api/v1/fission-pipeline/video-config', { configId, model: 'fixture-video', size: '720x1280' }, 403, reader.token);
    const videoSettings = await call('GET', '/api/v1/fission-pipeline/video-config'); assert.ok(!JSON.stringify(videoSettings).includes('test-key-never-return')); assert.equal(videoSettings.durationSeconds, 4);
    assert.equal(videoSettings.model, 'fixture-video', 'saved video override must not be replaced by the connection model');
    assert.equal(videoSettings.connections.find((c: any) => c.id === configId).model, 'vision-fixture');
    const readerVideoConfig = await call('GET', '/api/v1/fission-pipeline/video-config', undefined, 200, reader.token);
    assert.equal(readerVideoConfig.canEdit, false);
    assert.deepEqual(readerVideoConfig.connections, videoSettings.connections);
    const analysis = await run('frame-analysis', { renderMode: 'ai-original', analysisBasis: 'video-frames', transcribeAudio: true });
    assert.equal(analysis.status, 'succeeded', analysis.errorMessage); assert.equal(asrCalls, 1);
    assert.equal(analysis.timeoutSeconds, 1800, 'original-mode analysis must use the normal analysis timeout');
    assert.equal(analysis.maxRetries, 3, 'analysis failures must remain automatically retryable');
    const reviewUrl = `/api/v1/fission-pipeline/transcripts/${analysis.id}`;
    const draft = await call('GET', reviewUrl);
    assert.equal(draft.confirmed, false); assert.equal(draft.transcriptSource, 'proofread');
    assert.equal(draft.asrTranscript.segments[0].text, referenceText);
    assert.equal('subtitleEvidence' in draft, false); assert.equal('comparison' in draft, false);
    await call('POST', reviewUrl + '/confirm', { analysisVersionId: draft.analysisVersionId, expectedRevision: null, segments: draft.transcript.segments });
    const params = { renderMode: 'ai-original', analysisTaskId: analysis.id, productBrief: { facts: ['CLIENT_FORGED'] }, systemPrompt: 'CLIENT_FORGED', durationSeconds: 96 };
    const script = await run('storyboard', params); assert.equal(script.status, 'succeeded', script.errorMessage);
    assert.equal(script.timeoutSeconds, 1800, 'script analysis must not inherit the video-render timeout');
    assert.equal(script.maxRetries, 2, 'original script validation allows two automatic retries');
    const versions = await call('GET', `/api/v1/generation-tasks/${script.id}/versions`); assert.equal(versions[0].parameters.productBrief.revision, brief.revision); assert.equal(versions[0].parameters.durationSeconds, 4);
    const chatBefore = chatCalls;
    const single = await run('product-video', { ...params, storyboardTaskId: script.id }); assert.equal(single.status, 'succeeded', single.errorMessage);
    assert.equal(chatCalls, chatBefore); assert.equal(videoCalls, 1); assert.equal(single.timeoutSeconds, 43200); assert.equal(single.maxRetries, 2);
    const state = (await query<any>('SELECT provider_job_id,asset_id FROM fission_original_shots WHERE workspace_id=$1', [workspaceId]))!.rows[0]; assert.ok(state.asset_id); assert.equal(state.provider_job_id, 'original-1');
    const cached = await originalShot({ workspaceId, taskId: single.id, variantIndex: 1, shot: freshShot, brief: validateProductBrief(brief), reference: await prepareProductReference(image, '720x1280'), config: await videoConfig(workspaceId), onProgress: async () => {} });
    assert.equal(cached.generatedAssetId, state.asset_id); assert.equal(videoCalls, 1, 'cached shot must not submit paid generation again');
    const chatsBeforeSupplement = chatCalls; malformedOnce = true;
    const supplemented = await run('storyboard', { ...params, storyboardTaskId: script.id, appendStoryboard: true, count: 2 });
    assert.equal(supplemented.status, 'succeeded', JSON.stringify({ error: supplemented.errorMessage, result: supplemented.providerResult }));
    assert.equal(chatCalls, chatsBeforeSupplement + 2, 'malformed JSON is retried once for the missing script only');
    assert.equal(videoCalls, 1, 'adding scripts must not submit video generation');
    const supplementedVersions = await call('GET', `/api/v1/generation-tasks/${supplemented.id}/versions`);
    assert.equal(supplementedVersions[0].parameters.aiStructuredOutput.variants.length, 2);
    assert.deepEqual(supplementedVersions[0].parameters.aiStructuredOutput.variants[0], versions[0].parameters.aiStructuredOutput);
    const chatsBeforeBatch = chatCalls;
    const batch = await run('batch-fission', { ...params, storyboardTaskId: supplemented.id, count: 2 }); assert.equal(batch.status, 'succeeded', batch.errorMessage); assert.equal(videoCalls, 3); assert.equal(ttsCalls, 3);
    assert.equal(chatCalls, chatsBeforeBatch, 'matching saved scripts must be used without another creative-model call');
    const listed = await call('GET', `/api/v1/video-materials?pageSize=100&productId=${productId}`);
    const materials = listed.items.filter((m: any) => m.metadata.renderMode === 'ai-original'); assert.equal(materials.length, 3);
    for (const m of materials) {
      assert.equal(m.reviewStatus, 'approved'); assert.equal(m.metadata.sourceFootageReused, false); assert.equal(m.metadata.referenceVideoUsedFor, 'method-analysis-only'); assert.equal(m.metadata.productBrief.revision, brief.revision); assert.ok(m.metadata.timeline[0].generatedAssetId); assert.equal(m.metadata.timeline[0].sourceStartSeconds, undefined);
      assert.equal(m.metadata.timeline.at(-1).outputEndSeconds, 4);
      const preview = m.sourceUrl.startsWith('/')
        ? await app.inject({ method: 'GET', url: m.sourceUrl, headers: { authorization: 'Bearer ' + session.token } })
        : null;
      const bytes = preview ? (assert.equal(preview.statusCode, 200), preview.rawPayload)
        : Buffer.from(await (await fetch(m.sourceUrl)).arrayBuffer());
      const rgb = ffmpeg(['-i', 'pipe:0', '-frames:v', '1', '-vf', 'format=rgb24,crop=1:1:360:600', '-f', 'rawvideo', 'pipe:1'], bytes); assert.ok(rgb[1] > rgb[0] * 2 && rgb[1] > rgb[2] * 2, 'new green AI shot, never red/blue reference footage');
    }
    await call('POST', `/api/v1/video-materials/${materials[0].id}/approve`, {}, 409);
    await call('POST', `/api/v1/video-materials/${materials[1].id}/reject`, { reason: '商品外观需要调整' }, 409);
    copied = true; const bad = await run('storyboard', params); assert.equal(bad.status, 'failed'); assert.match(bad.errorMessage, /重复/); assert.equal(videoCalls, 3); copied = false;
    assert.equal(bad.errorCode, 'AI_ORIGINAL_PLAN_INVALID');
    const failedOutput = (await query<any>('SELECT provider_result FROM generation_tasks WHERE id=$1', [bad.id]))!.rows[0].provider_result;
    assert.equal(failedOutput.outputReferences.structured.shots[0].voiceover, referenceText);
    assert.ok(failedOutput.rawResponse, 'failed model response must be retained for diagnosis');
    assert.equal(failedOutput.metadata.originalResume, null);
    const retryTask = async (id: string) => {
      await call('POST', `/api/v1/generation-tasks/${id}/retry`, {});
      for (let i = 0; i < 350; i++) {
        const task = await call('GET', `/api/v1/generation-tasks/${id}`);
        if (['succeeded', 'failed'].includes(task.status)) {
          if (handlerFailure) throw handlerFailure;
          return task;
        }
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      assert.fail('worker did not finish retried task');
    };
    numericStrings = true;
    const chatsBeforeScriptRetry = chatCalls;
    const fixedScript = await retryTask(bad.id);
    numericStrings = false;
    assert.equal(fixedScript.status, 'succeeded', fixedScript.errorMessage);
    assert.equal(chatCalls, chatsBeforeScriptRetry + 1);
    assert.equal(videoCalls, 3, 'storyboard retry must not submit video generation');
    await call('POST', '/api/v1/generation-tasks', { type: 'batch-fission', productId, videoId, async: true, idempotencyKey: randomUUID(), parameters: { ...params, count: 0 } }, 400);
    invalidPlan = true;
    const interrupted = await run('batch-fission', { ...params, storyboardTaskId: script.id, count: 2 });
    invalidPlan = false;
    assert.equal(interrupted.status, 'failed'); assert.equal(interrupted.errorCode, 'AI_ORIGINAL_PLAN_INVALID');
    assert.match(interrupted.errorMessage, /第 2 版.*第 1 个镜头.*videoPrompt/);
    assert.equal(videoCalls, 3, 'validate all variants before any paid video submission');
    const invalidBatchOutput = (await query<any>('SELECT provider_result FROM generation_tasks WHERE id=$1', [interrupted.id]))!.rows[0].provider_result;
    assert.equal(invalidBatchOutput.outputReferences.structured.variants[1].shots[0].videoPrompt, '');
    assert.equal(invalidBatchOutput.metadata.originalResume, null, 'invalid plans must not be resumable');
    failContentOnce = true;
    const chatsBeforePlanRetry = chatCalls;
    const interruptedRender = await retryTask(interrupted.id);
    assert.equal(interruptedRender.status, 'failed'); assert.equal(interruptedRender.errorCode, 'VIDEO_PROVIDER_HTTP_ERROR');
    assert.equal(chatCalls, chatsBeforePlanRetry + 1, 'retry invalid batch must generate new plans');
    assert.equal(videoCalls, 4);
    const chatsBeforeRetry = chatCalls;
    badContentOnce = true;
    await call('POST', `/api/v1/generation-tasks/${interrupted.id}/retry`, {});
    for (let i = 0; i < 350; i++) {
      const badMediaTask = await call('GET', `/api/v1/generation-tasks/${interrupted.id}`);
      if (['succeeded', 'failed'].includes(badMediaTask.status)) { assert.equal(badMediaTask.status, 'failed'); break; }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    assert.equal((await query<any>('SELECT asset_id FROM fission_original_shots WHERE task_id=$1', [interrupted.id]))!.rows[0].asset_id, null, 'invalid media must never be cached as a ready asset');
    assert.equal(videoCalls, 4);
    await call('POST', `/api/v1/generation-tasks/${interrupted.id}/retry`, {});
    let resumed: any;
    for (let i = 0; i < 350; i++) {
      resumed = await call('GET', `/api/v1/generation-tasks/${interrupted.id}`);
      if (['succeeded', 'failed'].includes(resumed.status)) break;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    assert.equal(resumed.status, 'succeeded', resumed.errorMessage);
    assert.equal(chatCalls, chatsBeforeRetry, 'retry must reuse the saved batch scripts');
    assert.equal(videoCalls, 5, 'retry must resume the submitted shot and only submit the remaining shot');
    const chatsBeforeCustom = chatCalls;
    const seven = await run('storyboard', { ...params, storyboardTaskId: supplemented.id, appendStoryboard: true, count: 7 });
    assert.equal(seven.status, 'succeeded', seven.errorMessage);
    const sevenVersions = await call('GET', '/api/v1/generation-tasks/' + seven.id + '/versions');
    assert.equal(sevenVersions[0].parameters.aiStructuredOutput.variants.length, 7);
    assert.deepEqual(sevenVersions[0].parameters.aiStructuredOutput.variants[0], versions[0].parameters.aiStructuredOutput);
    assert.equal(chatCalls, chatsBeforeCustom + 5);
    const twentyOne = await run('storyboard', { ...params, storyboardTaskId: seven.id, appendStoryboard: true, count: 21 });
    assert.equal(twentyOne.status, 'succeeded', twentyOne.errorMessage);
    assert.equal(chatCalls, chatsBeforeCustom + 19);
    assert.equal(videoCalls, 5, 'custom storyboard counts must not submit video generation');
    invalidPlan = true;
    const customBatch = await run('batch-fission', { ...params, storyboardTaskId: script.id, count: 7 });
    invalidPlan = false;
    assert.equal(customBatch.status, 'failed');
    assert.match(customBatch.errorMessage, /第 2 版.*videoPrompt/);
    assert.equal(videoCalls, 5, 'custom batch passes count checks but validates scripts before rendering');
    await call('PUT', '/api/v1/fission-pipeline/video-config', { configId, model: 'fixture-video', size: '720x1280', durationSeconds: 15 });
    const staleDuration = await run('product-video', { ...params, storyboardTaskId: script.id }); assert.equal(staleDuration.status, 'failed'); assert.match(staleDuration.errorMessage, /分镜总时长/); assert.equal(videoCalls, 5);
    await restoreLegacyDuration();
    await call('PUT', `/api/v1/fission-pipeline/products/${productId}`, { ...briefInput, appearance: '商品新外观约束' });
    const stale = await run('product-video', { ...params, storyboardTaskId: script.id }); assert.equal(stale.status, 'failed'); assert.match(stale.errorMessage, /分镜|资料/); assert.equal(videoCalls, 5);
    fiveSecondFixture = true;
    await call('PUT', '/api/v1/fission-pipeline/video-config', { configId, model: 'minimax-h3', size: '720x1280', durationSeconds: 5 });
    const fiveScript = await run('storyboard', params, reader.token);
    assert.equal(fiveScript.status, 'succeeded', fiveScript.errorMessage);
    const beforeFive = videoCalls;
    const fiveVideo = await run('product-video', { ...params, storyboardTaskId: fiveScript.id }, reader.token);
    assert.equal(fiveVideo.status, 'succeeded', fiveVideo.errorMessage);
    assert.equal(videoCalls, beforeFive + 1);
    assert.equal(providerSeconds.at(-1), '5', 'ordinary user sends a single exact five-second video request');
    const fiveAssets = (await query<any>("SELECT metadata FROM assets WHERE workspace_id=$1 AND metadata->>'generationTaskId'=$2 AND metadata->>'kind'='ai-original-shot'", [workspaceId, fiveVideo.id]))!.rows;
    assert.equal(fiveAssets.length, 1);
    assert.equal(fiveAssets[0].metadata.requestedSeconds, 5);
    assert.equal(fiveAssets[0].metadata.durationPolicy, 'exact-v1');
    invalidMatch = true;
    const callsBeforeInvalid = videoCalls;
    const invalidAnalysis = await run('frame-analysis', { renderMode: 'ai-original', analysisBasis: 'video-frames', transcribeAudio: true });
    assert.equal(invalidAnalysis.status, 'failed');
    assert.equal(invalidAnalysis.errorCode, 'SHOT_MATCH_INVALID');
    assert.match(invalidAnalysis.errorMessage, /第 1 个镜头.*sourceStartSeconds/);
    const diagnostic = (await query<any>('SELECT provider_result FROM generation_tasks WHERE id=$1', [invalidAnalysis.id]))!.rows[0].provider_result;
    assert.equal(diagnostic.outputReferences.structured.shots[0].sourceEndSeconds, '1.8秒');
    assert.ok(diagnostic.rawResponse);
    assert.ok(diagnostic.metadata.transcriptCheckpoint.binding);
    assert.equal(diagnostic.metadata.analysisEvidence.transcript.segments[0].text, referenceText);
    const asrBeforeRetry = asrCalls;
    invalidMatch = false;
    const recovered = await retryTask(invalidAnalysis.id);
    assert.equal(recovered.status, 'succeeded', recovered.errorMessage);
    assert.equal(asrCalls, asrBeforeRetry, 'format correction retry reuses the saved original transcript');
    assert.equal(videoCalls, callsBeforeInvalid, 'matching correction never submits a video job');
    const recoveredVersions = await call('GET', '/api/v1/generation-tasks/' + recovered.id + '/versions');
    assert.equal(recoveredVersions[0].parameters.aiStructuredOutput.shots[0].sourceEndSeconds, 1.8);

  } finally {
    const objects = await query<{ bucket: string; key: string; poster: string | null }>('SELECT bucket,object_key AS key,metadata->>\'posterObjectKey\' AS poster FROM assets WHERE workspace_id=$1', [workspaceId]);
    for (const object of objects?.rows ?? []) {
      await storage.deleteObject(object.bucket, object.key);
      if (object.poster) await storage.deleteObject(object.bucket, object.poster);
    }
    for (const id of taskIds) for (const attempt of [0, 1, 2, 3]) { const job = await queue?.getJob(generationJobId(id, attempt)); if (job && await job.getState() !== 'active') await job.remove(); }
    await app.close();
    await new Promise<void>(resolve => mock.close(() => resolve()));
    await closeQueues(); await closeRedis(); await closeDatabase();
    await dispose();
    if(previousRedis===undefined)delete process.env.REDIS_URL;else process.env.REDIS_URL=previousRedis;
  }
});
