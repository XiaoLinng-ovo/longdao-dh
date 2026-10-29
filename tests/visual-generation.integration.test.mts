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
import { prepareVideoFrameAnalysis } from '../apps/server/src/modules/video-frame-analysis.ts';

test('isolated API -> BullMQ worker -> stored video -> four images -> model -> version and previews', {
  skip: !process.env.DATABASE_URL || !process.env.REDIS_URL, timeout: 180000,
}, async () => {
  const workspaceId = randomUUID(), organizationId = randomUUID(), userId = randomUUID();
  const videoId = randomUUID(), assetId = randomUUID();
  const storage = getObjectStorage(), app = buildApp();
  const queue = getQueue('generation')!;
  const tasks: string[] = [];
  let modelCalls = 0;
  const mock = createServer(async (request, response) => {
    try {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const images = body.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content.filter((part: any) => part.type === 'image_url') : []);
      assert.equal(images.length, 4);
      assert.ok(images.every((image: any) => image.image_url.url.startsWith('data:image/jpeg;base64,')));
      modelCalls += 1;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ id: 'visual-integration-fixture', choices: [{ message: { content: JSON.stringify({
        scene: 'Top red and bottom blue', person: 'No people', product: 'No product', mood: 'Bright colors',
        hook: 'Suggested hook', audience: 'Uncertain', direction: 'Color contrast', reason: 'Visible colors',
      }) } }] }));
    } catch { response.statusCode = 400; response.end('{"error":{"message":"Expected four actual frames"}}'); }
  });
  await new Promise<void>(resolve => mock.listen(0, '127.0.0.1', resolve));
  try {
    const address = mock.address() as { port: number };
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Visual isolated verification']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Visual verification']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@verification.invalid', 'Visual verifier']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, workspaceId]);
      if (process.env.VERIFY_REAL_VISION === 'true') {
        await c.query(`INSERT INTO ai_model_configs(workspace_id,name,base_url,api_key,model,is_default)
          SELECT $1,'Isolated real vision verification',base_url,api_key,model,true FROM ai_model_configs WHERE id=$2`,
        [workspaceId, '5c366e0e-d12b-438d-88aa-f5277842298e']);
      } else {
        await c.query(`INSERT INTO ai_model_configs(workspace_id,name,base_url,api_key,model,is_default)
          VALUES($1,'Visual fixture',$2,'fixture','vision-fixture',true)`, [workspaceId, `http://127.0.0.1:${address.port}`]);
      }
    });
    const session = await createSession(userId, workspaceId);
    const call = async (method: 'GET' | 'POST', url: string, payload?: unknown, expected = 200) => {
      const res = await app.inject({ method, url, headers: { authorization: 'Bearer ' + session.token }, ...(payload ? { payload } : {}) });
      assert.equal(res.statusCode, expected, url + ' ' + res.body); return res.json().data;
    };
    const bytes = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'color=c=red:s=320x240:r=10:d=2', '-vf', 'drawbox=x=0:y=120:w=320:h=120:color=blue:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'],
    { maxBuffer: 4 * 1024 * 1024, windowsHide: true, timeout: 15000 });
    const key = workspaceId + '/visual-fixture.mp4';
    await storage.ensureBucket();
    await storage.putObject({ objectKey: key, body: bytes, mimeType: 'video/mp4' });
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
      VALUES($1,$2,$3,$4,'video','video/mp4',$5,'ready')`, [assetId, workspaceId, storage.defaultBucket, key, bytes.length]);
    await query(`INSERT INTO video_materials(id,workspace_id,asset_id,title) VALUES($1,$2,$3,'Synthetic video')`, [videoId, workspaceId, assetId]);
    await assert.rejects(() => prepareVideoFrameAnalysis(randomUUID(), randomUUID(), videoId), /原视频文件/);
    const request = { type: 'frame-analysis', async: true, idempotencyKey: randomUUID(),
      parameters: { analysisBasis: 'video-frames', sourceVideo: { id: videoId }, visualFrames: [{ dataUrl: 'CLIENT_FORGED_IMAGE' }] } };
    const originalAdd = queue.add;
    try {
      queue.add = async () => { throw new Error('Isolated queue submission failure'); };
      await call('POST', '/api/v1/generation-tasks', request, 503);
    } finally { queue.add = originalAdd; }
    const failed = (await query<any>('SELECT id,status,error_code FROM generation_tasks WHERE workspace_id=$1 AND idempotency_key=$2', [workspaceId, request.idempotencyKey]))!.rows[0];
    tasks.push(failed.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error_code, 'ASYNC_UNAVAILABLE');
    assert.equal((await query('SELECT 1 FROM generation_task_events WHERE task_id=$1 AND action=\'failed\'', [failed.id]))!.rowCount, 1);
    await call('POST', `/api/v1/generation-tasks/${failed.id}/retry`, {});
    let completed;
    for (let i = 0; i < 240; i++) {
      completed = await call('GET', `/api/v1/generation-tasks/${failed.id}`);
      if (['succeeded', 'failed'].includes(completed.status)) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.equal(completed.status, 'succeeded', JSON.stringify({ error: completed.errorMessage, status: completed.status }));
    assert.equal(completed.retryCount, 1);
    assert.ok(await queue.getJob(generationJobId(failed.id, 1)));
    assert.equal((await call('POST', '/api/v1/generation-tasks', request, 200)).id, failed.id);
    const versions = await call('GET', `/api/v1/generation-tasks/${failed.id}/versions`);
    assert.equal(versions[0].parameters.analysisEvidence.analysisBasis, 'video-frames');
    assert.equal(versions[0].parameters.analysisEvidence.frames.length, 4);
    assert.equal(versions[0].parameters.analysisEvidence.audioAnalyzed, false);
    assert.deepEqual(versions[0].inputAssetIds, [assetId]);
    assert.equal(versions[0].parameters.sourceContext.videoId, videoId);
    assert.ok(versions[0].parameters.aiStructuredOutput.scene);
    const preview = await fetch(versions[0].parameters.analysisEvidence.frames[0].url);
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('content-type'), 'image/jpeg');
    if (process.env.VERIFY_REAL_VISION !== 'true') assert.equal(modelCalls, 1);
    console.log(JSON.stringify({ realModel: process.env.VERIFY_REAL_VISION === 'true', status: completed.status,
      model: completed.model, requestId: completed.providerRequestId, frameCount: 4, scene: versions[0].parameters.aiStructuredOutput.scene }));
    // Missing and foreign source bytes must fail before invoking a model.
    const missing = await call('POST', '/api/v1/generation-tasks', { ...request, idempotencyKey: randomUUID(), parameters: { analysisBasis: 'video-frames', sourceVideo: { id: randomUUID() } } }, 201);
    tasks.push(missing.id);
    let invalid;
    for (let i = 0; i < 40; i++) {
      invalid = await call('GET', `/api/v1/generation-tasks/${missing.id}`);
      if (invalid.status === 'failed') break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.equal(invalid.errorCode, 'SOURCE_VIDEO_FILE_REQUIRED');
    if (process.env.VERIFY_REAL_VISION !== 'true') assert.equal(modelCalls, 1);
  } finally {
    const objects = await query<{ bucket: string; key: string }>('SELECT bucket,object_key AS key FROM assets WHERE workspace_id=$1', [workspaceId]);
    for (const object of objects?.rows ?? []) await storage.deleteObject(object.bucket, object.key);
    for (const id of tasks) for (const attempt of [0, 1]) {
      const job = await queue.getJob(generationJobId(id, attempt));
      if (job && await job.getState() !== 'active') await job.remove();
    }
    await app.close();
    await withTransaction(async c => {
      for (const table of ['generation_task_events', 'generation_versions']) await c.query(`DELETE FROM ${table} WHERE task_id IN (SELECT id FROM generation_tasks WHERE workspace_id=$1)`, [workspaceId]);
      for (const table of ['generation_tasks', 'outbox_events', 'audit_logs', 'video_materials', 'assets', 'ai_model_configs', 'sessions', 'memberships']) await c.query(`DELETE FROM ${table} WHERE workspace_id=$1`, [workspaceId]);
      await c.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
      await c.query('DELETE FROM users WHERE id=$1', [userId]);
      await c.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
    });
    await new Promise<void>(resolve => mock.close(() => resolve()));
    await closeQueues(); await closeRedis(); await closeDatabase();
  }
});
