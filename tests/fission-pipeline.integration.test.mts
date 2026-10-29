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
import { prepareSourceRemix } from '../apps/server/src/modules/source-remix-service.ts';

test('isolated API -> queue -> ASR + images -> saved storyboard -> voice + real source + subtitles -> preview + review', {
  skip: !process.env.DATABASE_URL || !process.env.REDIS_URL, timeout: 240000,
}, async () => {
  const workspaceId = randomUUID(), organizationId = randomUUID(), userId = randomUUID(), readerId = randomUUID();
  const videoId = randomUUID(), assetId = randomUUID(), productId = randomUUID(), configId = randomUUID();
  const storage = getObjectStorage(), app = buildApp(), queue = getQueue('generation')!;
  const taskIds: string[] = [];
  let asrCalls = 0, subtitleCalls = 0, ttsCalls = 0, chatCalls = 0, invalidMatch = false, duplicateVariants = false, archiveDuringSpeech = false, chatUnavailable = false;
  let handlerFailure: unknown;
  const ffmpeg = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args],
    { maxBuffer: 8 * 1024 * 1024, windowsHide: true, timeout: 20000 });
  const wav = ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.7', '-ar', '24000', '-f', 'wav', 'pipe:1']);
  const shot = { sourceStartSeconds: 0, sourceEndSeconds: 1, sellingPoint: '颜色演示', voiceover: '查看红蓝色彩的实际画面', visual: '上红下蓝的画面，不存在可验证的产品功效' };
  const storyboard = { title: '隔离测试分镜', shots: [shot], publishCopy: '原素材配音测试' };
  const mock = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString();
      if (req.url === '/v1/video/subtitles') {
        subtitleCalls++; res.statusCode = 500; res.end('subtitle OCR must not be called'); return;
      }
      if (req.url === '/v1/audio/transcriptions') {
        asrCalls++; assert.ok(raw.includes('verbose_json')); assert.ok(raw.includes('whisper-fixture'));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ segments: [{ start: 0, end: 1, text: '这是原口播转写测试' }] })); return;
      }
      if (req.url === '/v1/audio/speech') {
        ttsCalls++; const request = JSON.parse(raw); assert.equal(request.response_format, 'wav');
        assert.equal(request.model, 'tts-fixture'); assert.equal(request.voice, 'fixture-voice');
        if (archiveDuringSpeech) await query("UPDATE video_materials SET metadata=metadata || jsonb_build_object('archivedAt',now()::text) WHERE id=$1 AND workspace_id=$2", [videoId, workspaceId]);
        assert.ok(request.input.trim()); res.setHeader('content-type', 'audio/wav'); res.end(wav); return;
      }
      assert.equal(req.url, '/v1/chat/completions');
      const body = JSON.parse(raw), prompt = body.messages.map((message: any) => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n');
      if (prompt.includes('电商口播转写核查 Skill')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ corrections: [], issues: [] }) } }] })); return;
      }
      chatCalls++;
      if (chatUnavailable) {
        res.statusCode = 502; res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { message: 'Upstream service temporarily unavailable' } })); return;
      }
      assert.ok(prompt.includes('这是原口播转写测试'), 'saved ASR must be present in vision and rewrite prompts');
      const images = body.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content.filter((part: any) => part.type === 'image_url') : []);
      let output: unknown;
      if (images.length) {
        assert.equal(images.length, 4); assert.ok(images.every((part: any) => part.image_url.url.startsWith('data:image/jpeg;base64,')));
        output = { scene: '红蓝色块', person: '无人物', product: '未见商品', mood: '明亮', hook: '观察色彩',
          shots: [{ ...shot, ...(invalidMatch ? { sourceEndSeconds: 999 } : {}) }] };
      } else if (prompt.includes('"taskType": "batch-fission"')) {
        assert.ok(prompt.includes('confirmedStoryboard')); assert.ok(prompt.includes('shotMatches'));
        output = { variants: [{ ...storyboard, title: '改写版本一' }, { ...storyboard, title: '改写版本二',
          shots: [{ ...shot, voiceover: duplicateVariants ? shot.voiceover : '换个角度观察原片中的两种颜色' }] }] };
      } else output = storyboard;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'fission-fixture', choices: [{ message: { content: JSON.stringify(output) } }] }));
    } catch (error) { handlerFailure = error; res.statusCode = 400; res.end('{"error":{"message":"fixture contract failed"}}'); }
  });
  await new Promise<void>(resolve => mock.listen(0, '127.0.0.1', resolve));
  try {
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Fission isolated test']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Fission isolated test']);
      for (const [id, role] of [[userId, 'platform_admin'], [readerId, 'reviewer']]) {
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
    async function run(type: string, parameters: Record<string, unknown>) {
      const submitted = await call('POST', '/api/v1/generation-tasks', { type, productId, videoId, async: true, idempotencyKey: randomUUID(), parameters }, 201);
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
    const analysis = await run('frame-analysis', { analysisBasis: 'video-frames', transcribeAudio: true,
      visualFrames: [{ dataUrl: 'CLIENT_FORGED' }], analysisEvidence: { audioAnalyzed: true, transcript: 'FORGED' } });
    assert.equal(analysis.status, 'succeeded', analysis.errorMessage); assert.equal(asrCalls, 1);
    const versions = await call('GET', `/api/v1/generation-tasks/${analysis.id}/versions`);
    const evidence = versions[0].parameters.analysisEvidence;
    assert.equal(evidence.audioAnalyzed, true); assert.equal(evidence.transcript.segments[0].text, '这是原口播转写测试');
    assert.equal(evidence.frames.length, 4); assert.deepEqual(versions[0].inputAssetIds, [assetId]);
    await assert.rejects(() => prepareSourceRemix(randomUUID(), videoId, analysis.id, productId), /缺少|尚无/);
    await assert.rejects(() => prepareSourceRemix(workspaceId, videoId, analysis.id, productId), /确认/);
    const reviewUrl = `/api/v1/fission-pipeline/transcripts/${analysis.id}`;
    const draft = await call('GET', reviewUrl);
    assert.equal(draft.confirmed, false); assert.equal(draft.transcriptSource, 'proofread');
    assert.equal(draft.proofread.status, 'completed');
    assert.equal(draft.asrTranscript.segments[0].text, '这是原口播转写测试');
    assert.equal('subtitleEvidence' in draft, false); assert.equal('comparison' in draft, false);
    assert.equal(subtitleCalls, 0);
    const checkBody = { analysisVersionId: draft.analysisVersionId, expectedProofreadRevision: null };
    await call('POST', reviewUrl + '/proofread', checkBody, 403, reader.token);
    await call('POST', reviewUrl + '/proofread', { ...checkBody, analysisVersionId: randomUUID() }, 409);
    await call('POST', `/api/v1/fission-pipeline/transcripts/${randomUUID()}/proofread`, checkBody, 404);
    const checked = await call('POST', reviewUrl + '/proofread', checkBody);
    assert.equal(checked.confirmed, false); assert.ok(checked.proofreadRevision);
    assert.equal(checked.asrTranscript.segments[0].text, '这是原口播转写测试');
    await call('POST', reviewUrl + '/proofread', checkBody, 409);
    await assert.rejects(() => prepareSourceRemix(workspaceId, videoId, analysis.id, productId), /确认/);
    const confirmation = { analysisVersionId: draft.analysisVersionId, expectedRevision: null, expectedProofreadRevision: checked.proofreadRevision, segments: [{ start: 0, end: 1, text: '这是原口播转写测试，人工核查修正' }] };
    await call('POST', reviewUrl + '/confirm', { ...confirmation, expectedProofreadRevision: null }, 409);
    await call('POST', reviewUrl + '/confirm', confirmation, 403, reader.token);
    await call('POST', reviewUrl + '/confirm', { ...confirmation, segments: [{ start: 1, end: 0, text: '错误时间' }] }, 400);
    const confirmed = await call('POST', reviewUrl + '/confirm', confirmation);
    assert.equal(confirmed.confirmed, true); assert.ok(confirmed.revision);
    await call('POST', reviewUrl + '/proofread', { ...checkBody, expectedProofreadRevision: checked.proofreadRevision }, 409);
    await call('POST', reviewUrl + '/confirm', confirmation, 409);
    const reloaded = await call('GET', reviewUrl);
    assert.equal(reloaded.transcript.segments[0].text, confirmation.segments[0].text);
    assert.equal(reloaded.asrTranscript.segments[0].text, '这是原口播转写测试');
    assert.equal((await prepareSourceRemix(workspaceId, videoId, analysis.id, productId)).evidence.transcript.text, confirmation.segments[0].text);
    await assert.rejects(() => prepareSourceRemix(workspaceId, videoId, analysis.id, randomUUID()), /商品不一致/);
    const params = { renderMode: 'source-remix', analysisTaskId: analysis.id };
    const script = await run('storyboard', params); assert.equal(script.status, 'succeeded', script.errorMessage);
    const chatBeforeRender = chatCalls;
    const single = await run('product-video', { ...params, storyboardTaskId: script.id });
    assert.equal(single.status, 'succeeded', single.errorMessage);
    assert.equal(chatCalls, chatBeforeRender, 'single video must execute saved storyboard, not regenerate it');
    const batch = await run('batch-fission', { ...params, storyboardTaskId: script.id, count: 2 });
    assert.equal(batch.status, 'succeeded', batch.errorMessage);
    assert.equal(ttsCalls, 3);
    const listed = await call('GET', `/api/v1/video-materials?pageSize=100&productId=${productId}`);
    const materials = listed.items.filter((item: any) => item.metadata.renderMode === 'source-remix');
    assert.equal(materials.length, 3);
    for (const item of materials) {
      assert.equal(item.reviewStatus, 'pending'); assert.equal(item.metadata.sourceVideoId, videoId);
      assert.equal(item.metadata.sourceAssetId, assetId); assert.equal(item.metadata.analysisTaskId, analysis.id);
      assert.equal(item.metadata.subtitleTiming, 'sentence-estimated'); assert.equal(item.metadata.syntheticVoice, true);
      assert.ok(item.sourceUrl); const preview = await fetch(item.sourceUrl); assert.equal(preview.status, 200);
      assert.ok((await preview.arrayBuffer()).byteLength > 1000);
    }
    await call('POST', `/api/v1/video-materials/${materials[0].id}/approve`, {});
    await call('POST', `/api/v1/video-materials/${materials[1].id}/reject`, {}, 400);
    await call('POST', `/api/v1/video-materials/${materials[1].id}/reject`, { reason: '需要修改配音' });
    await call('POST', `/api/v1/video-materials/${materials[0].id}/approve`, {}, 409);
    duplicateVariants = true;
    const duplicate = await run('batch-fission', { ...params, storyboardTaskId: script.id, count: 2 });
    assert.equal(duplicate.status, 'failed'); assert.match(duplicate.errorMessage, /重复脚本/); assert.equal(ttsCalls, 3);
    invalidMatch = true;
    const badAnalysis = await run('frame-analysis', { analysisBasis: 'video-frames', transcribeAudio: true });
    assert.equal(badAnalysis.errorCode, 'SHOT_MATCH_INVALID');
    const noAnalysis = await run('product-video', { renderMode: 'source-remix', storyboardTaskId: script.id });
    assert.equal(noAnalysis.errorCode, 'SOURCE_REMIX_NOT_READY');
    archiveDuringSpeech = true;
    const archived = await run('product-video', { ...params, storyboardTaskId: script.id });
    assert.equal(archived.status, 'failed'); assert.match(archived.errorMessage, /原素材已归档或不可用/);
    assert.equal(ttsCalls, 4);
    assert.equal((await query('SELECT id FROM video_materials WHERE workspace_id=$1 AND metadata->>\'renderMode\'=\'source-remix\'', [workspaceId]))?.rowCount, 3);
    await call('POST', '/api/v1/generation-tasks', { type: 'product-video', productId, videoId, async: true, idempotencyKey: randomUUID(),
      parameters: { ...params, storyboardTaskId: script.id } }, 404);
    assert.equal(ttsCalls, 4);
    assert.equal((await query('SELECT review_status FROM video_materials WHERE id=$1 AND workspace_id=$2', [videoId, workspaceId]))?.rows[0].review_status, 'pending', 'generation must not silently approve the source');
    await query("UPDATE video_materials SET metadata=metadata - 'archivedAt' WHERE id=$1 AND workspace_id=$2", [videoId, workspaceId]);
    await call('POST', reviewUrl + '/confirm', { ...confirmation, expectedRevision: confirmed.revision, segments: [{ start: 0, end: 1, text: '这是原口播转写测试，第二次核查修正' }] });
    const stale = await run('product-video', { ...params, storyboardTaskId: script.id });
    assert.equal(stale.status, 'failed'); assert.match(stale.errorMessage, /分镜|核查/); assert.equal(ttsCalls, 4);
    invalidMatch = false; chatUnavailable = true;
    const asrBeforeFailure = asrCalls, chatBeforeFailure = chatCalls;
    const unavailable = await run('frame-analysis', { analysisBasis: 'video-frames', transcribeAudio: true });
    assert.equal(unavailable.status, 'failed'); assert.match(unavailable.errorMessage, /口播转写已保存/);
    assert.equal(asrCalls, asrBeforeFailure + 1); assert.equal(chatCalls, chatBeforeFailure + 3);
    const checkpoint = unavailable.providerResult.metadata;
    assert.equal(checkpoint.providerFailure.httpStatus, 502);
    assert.equal(checkpoint.providerFailure.attempts, 3);
    assert.equal(checkpoint.analysisStage, 'matching');
    assert.ok(checkpoint.transcriptCheckpoint.binding);
    assert.equal(checkpoint.analysisEvidence.transcript.segments[0].text, '这是原口播转写测试');
    assert.equal((await call('GET', `/api/v1/generation-tasks/${unavailable.id}/versions`)).length, 0);
    chatUnavailable = false;
    await call('POST', `/api/v1/generation-tasks/${unavailable.id}/retry`, {});
    let retried = unavailable;
    for (let i = 0; i < 350; i++) {
      retried = await call('GET', `/api/v1/generation-tasks/${unavailable.id}`);
      if (['succeeded', 'failed', 'cancelled'].includes(retried.status)) break;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    assert.equal(retried.status, 'succeeded', retried.errorMessage);
    assert.equal(asrCalls, asrBeforeFailure + 1, 'same-task retry must reuse the saved transcript');
    const retriedVersions = await call('GET', `/api/v1/generation-tasks/${unavailable.id}/versions`);
    assert.equal(retriedVersions[0].parameters.analysisEvidence.transcript.segments[0].text, '这是原口播转写测试');
    console.log(JSON.stringify({ workflow: 'source-remix', ASR: 'timestamped', variants: 3, preview: 'HTTP 200', review: 'approve/reject verified', services: 'local fixtures; actual FFmpeg/storage/queue' }));
  } finally {
    const objects = await query<{ bucket: string; key: string; poster: string | null }>('SELECT bucket,object_key AS key,metadata->>\'posterObjectKey\' AS poster FROM assets WHERE workspace_id=$1', [workspaceId]);
    for (const object of objects?.rows ?? []) {
      await storage.deleteObject(object.bucket, object.key);
      if (object.poster) await storage.deleteObject(object.bucket, object.poster);
    }
    for (const id of taskIds) { const job = await queue.getJob(generationJobId(id)); if (job && await job.getState() !== 'active') await job.remove(); }
    await app.close();
    await withTransaction(async c => {
      for (const table of ['generation_task_events', 'generation_versions']) await c.query(`DELETE FROM ${table} WHERE task_id IN (SELECT id FROM generation_tasks WHERE workspace_id=$1)`, [workspaceId]);
      for (const table of ['generation_tasks', 'outbox_events', 'audit_logs', 'video_materials', 'assets', 'products', 'workspace_settings', 'ai_model_configs', 'sessions', 'memberships']) await c.query(`DELETE FROM ${table} WHERE workspace_id=$1`, [workspaceId]);
      await c.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
      await c.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[userId, readerId]]);
      await c.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
    });
    await new Promise<void>(resolve => mock.close(() => resolve()));
    await closeQueues(); await closeRedis(); await closeDatabase();
  }
});
