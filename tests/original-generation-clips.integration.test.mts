import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { dispatchFissionBatches } from '../apps/server/src/modules/fission-batches.ts';
import { defaultRecreationOptions } from '../apps/server/src/infrastructure/recreation-options.ts';

test('legacy storyboard worker uses the real model, retries illegal clip lengths before audit and saves legal clips', {
  skip: !process.env.DATABASE_URL, timeout: 120000,
}, async t => {
  const dispose = await billingTestDatabase(), redis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const app = buildApp(); app.log.level = 'silent';
  const [org, workspace, user, sourceAsset, picture, video, reference] = Array.from({ length: 7 }, () => randomUUID());
  const image = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const objects = new Map<string, Buffer>([['cup.png', image]]), storage = getObjectStorage();
  let scripts = 0, audits = 0;
  t.mock.method(storage, 'isConfigured', () => true);
  t.mock.method(storage, 'ensureBucket', async () => 'fixture');
  t.mock.method(storage, 'headObject', async () => true);
  t.mock.method(storage, 'inspectObject', async (_bucket, key) => ({ byteSize: objects.get(key)?.length ?? 100, mimeType: key.endsWith('.png') ? 'image/png' : 'application/json' }));
  t.mock.method(storage, 'readObject', async (_bucket, key) => { assert.ok(objects.has(key), key); return objects.get(key)!; });
  t.mock.method(storage, 'putObject', async input => { const body = Buffer.from(input.body); objects.set(input.objectKey, body); return { bucket: 'fixture', objectKey: input.objectKey, byteSize: body.length }; });
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    try {
    assert.equal(String(input), 'https://ai.longdaoec.com/v1/chat/completions', 'real video, pricing and supplier access are forbidden');
    const body = JSON.parse(String(init?.body)), text = body.messages.flatMap((message: any) => typeof message.content === 'string' ? [message.content] : message.content.filter((part: any) => part.type === 'text').map((part: any) => part.text)).find((text: string) => text.trim().startsWith('{'));
    const data = JSON.parse(text);
    let result: unknown;
    if (data.purpose === 'fission-fact-audit') {
      audits++;
      result = { approved: true, issues: [], warnings: [], contentReview: { requiredFit: true, actionFeasible: true, narrativeComplete: true, readable: true, planConsistent: true } };
    } else {
      scripts++;
      assert.equal(data.videoGeneration.model, 'seedance-2.0');
      assert.deepEqual(data.videoGeneration.allowedShotDurations, [4,5,6,7,8,9,10,11,12,13,14,15]);
      assert.deepEqual(data.videoGeneration.segmentation.segments.map((segment: any) => segment.durationSeconds), [15]);
      const plan = structuredClone(data.requiredOutput);
      // Simulate the reported LLM error despite a correct schema. No invalid script reaches audit.
      if (scripts === 1) plan.shots = Array.from({ length: 5 }, (_, index) => ({ ...plan.shots[0], index: index + 1, durationSeconds: 3 }));
      else assert.match(data.validationFeedback, /不支持 3 秒/);
      result = plan;
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    } catch (error) { console.error('Mock provider assertion:', error); throw error; }
  });
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Clip fixture')", [org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Clip workspace')", [workspace, org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Clip editor')", [user, user + '@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')", [user, workspace]);
    await query('INSERT INTO user_access_policies(user_id,can_generate_video) VALUES($1,true)', [user]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')", [org, user]);
    for (const [id, key, type, mime] of [[sourceAsset, 'ref.mp4', 'video', 'video/mp4'], [picture, 'cup.png', 'image', 'image/png']]) {
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,$4,$5,100,'ready')", [id, workspace, key, type, mime]);
    }
    await query("INSERT INTO video_materials(id,workspace_id,asset_id,title,duration_seconds) VALUES($1,$2,$3,'Reference',15)", [video, workspace, sourceAsset]);
    const token = (await createSession(user, workspace)).token;
    const call = async (method: any, url: string, payload?: unknown) => {
      const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload === undefined ? {} : { payload }) });
      assert.equal(response.statusCode, 200, response.body); return response.json().data;
    };
    for (const [capability, model] of [['storyboard', 'fixture-script'], ['video_generation', 'seedance-2.0']]) {
      const settings = await call('POST', '/api/v1/enterprise/ai/configs', { name: capability, model, apiKey: 'fixture-only', enabled: true });
      const config = settings.configs.find((entry: any) => entry.name === capability);
      await call('PUT', '/api/v1/enterprise/ai/bindings/' + capability, { configId: config.id, expectedRevision: 0, expectedConfigRevision: config.revision });
    }
    const ai = await call('GET', '/api/v1/enterprise/ai');
    await call('PUT', '/api/v1/enterprise/ai', { expectedRevision: ai.revision, enabled: true });
    const created = await call('POST', '/api/v1/recreation-sessions', {});
    const session = await call('PUT', '/api/v1/recreation-sessions/' + created.id, { ...created, name: '杯子', appearance: '白色杯子', facts: ['容量500ml'], prohibitedClaims: '', imageAssetIds: [picture] });
    const batch = await call('POST', '/api/v1/fission-batches', { sourceIds: [video], recreationSessionId: created.id, requestKey: randomUUID() });
    const path = '/api/v1/fission-batches/' + batch.id, item = batch.items[0];
    await call('PATCH', path + '/items/' + item.id, { revision: item.revision, draft: { recreationOptions: defaultRecreationOptions({ durationSeconds: 15, size: '720x1280' }) } });
    await query("INSERT INTO generation_tasks(id,workspace_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,'frame-analysis','succeeded',$4,$5::jsonb,$6)",
      [reference, workspace, video, randomUUID(), JSON.stringify({ workflowVersion: 2, renderMode: 'ai-original', sourceAssetId: sourceAsset, sourceVideo: { durationSeconds: 15 } }), user]);
    await query("INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision,dispatched) VALUES($1,$2,$3,$4,'transcript',0,1,true)", [reference, batch.id, item.id, workspace]);
    await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)', [workspace, reference, JSON.stringify({
      analysisEvidence: { analysisBasis: 'video-frames', audioAnalyzed: true, videoId: video, inputAssetId: sourceAsset, durationSeconds: 15, frames: [{ assetId: sourceAsset, timeSeconds: 0 }, { assetId: sourceAsset, timeSeconds: 14 }], referenceCoverage: { mode: 'visual-only', omittedSegments: 1 } },
      aiStructuredOutput: { scene: '桌面', creativeMethod: { hookPattern: '提问', pacing: '快剪', demonstration: '开盖', conversion: '查看', reusableTechniques: ['展示'], avoidCopying: ['原话'] }, shots: [{ visual: '桌面', sourceStartSeconds: 0, sourceEndSeconds: 15 }] },
    })]);
    const plan = await call('POST', path + '/plan', { stage: 'create', itemIds: [item.id], requestKey: randomUUID() });
    assert.equal(plan.specs.length, 1, JSON.stringify(plan.skipped));
    assert.equal(plan.specs[0].body.parameters.videoGenerationModel, 'seedance-2.0');
    assert.equal(plan.specs[0].body.parameters.creativePolicyVersion, undefined, 'reproduces the old workflow branch');
    await call('POST', path + '/commit', { operationId: plan.operationId });
    const tasks = await dispatchFissionBatches(); assert.equal(tasks.length, 1);
    const result = await processGenerationJob({ data: { taskId: tasks[0], workspaceId: workspace, jobType: 'storyboard' }, log: async () => undefined, updateProgress: async () => undefined } as never);
    const task = (await query('SELECT status,error_code,error_message,provider_result FROM generation_tasks WHERE id=$1', [tasks[0]]))!.rows[0];
    assert.equal(task.status, 'succeeded', JSON.stringify({ result, code: task.error_code, message: task.error_message }));
    assert.equal(scripts, 2); assert.equal(audits, 1);
    assert.deepEqual(task.provider_result.outputReferences.structured.shots.map((shot: any) => shot.durationSeconds), [15]);
    assert.equal((await query('SELECT count(*)::int n FROM fission_original_shots'))!.rows[0].n, 0);
  } finally {
    await app.close(); process.env.REDIS_URL = redis;
    if (redis === undefined) delete process.env.REDIS_URL;
    await dispose();
  }
});
