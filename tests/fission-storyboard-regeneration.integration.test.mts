import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { grantCredits } from '../apps/server/src/modules/billing/service.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('regenerated storyboards get independent video tasks without bypassing submission safety', {
  skip: !process.env.DATABASE_URL, timeout: 120000,
}, async t => {
  const dispose = await billingTestDatabase(), redis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const app = buildApp(); app.log.level = 'silent';
  const org = randomUUID(), workspace = randomUUID(), user = randomUUID();
  const product = randomUUID(), source = randomUUID(), image = randomUUID(), sourceAsset = randomUUID();
  let token = '';
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) => {
    const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().data;
  };
  try {
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Storyboard regression']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Fixture']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', 'Fixture']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, workspace]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')", [org, user]);
      await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','product.png','image','image/png',10,'ready')", [image, workspace]);
      await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','source.mp4','video','video/mp4',10,'ready')", [sourceAsset, workspace]);
      const brief = { name: 'Product', facts: ['Fact'], appearance: 'White cup', imageAssetIds: [image], revision: 'product-revision' };
      await c.query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [product, workspace, 'Product', JSON.stringify({ fissionProductBrief: brief })]);
      await c.query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)', [source, workspace, product, sourceAsset, 'Source']);
      await grantCredits(c, { organizationId: org, workspaceId: workspace, actorId: user, credits: 3000, kind: 'gift', key: 'regeneration-fixture', note: 'Local test credits' });
    });
    token = (await createSession(user, workspace)).token;
    await call('PUT', '/api/v1/fission-pipeline/video-config', { durationSeconds: 4, size: '720x1280' });
    const batch = await call('POST', '/api/v1/fission-batches', { sourceIds: [source], requestKey: randomUUID(), newBatch: true });
    const item = batch.items[0], path = '/api/v1/fission-batches/' + batch.id;
    let sequence = 0;
    const seedTask = async (stage: string, revision: number, status: string, parameters: Record<string, unknown>, variant = 0) => {
      const id = randomUUID(), key = 'fixture-' + id;
      await query(`INSERT INTO generation_tasks(id,workspace_id,product_id,video_id,task_type,status,idempotency_key,parameters,created_by,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,now()-interval '1 minute'+$10*interval '1 second')`,
      [id, workspace, product, source, stage === 'generate' ? 'product-video' : stage === 'storyboard' ? 'storyboard' : 'frame-analysis', status, key, JSON.stringify(parameters), user, sequence++]);
      await query('INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision,dispatched) VALUES($1,$2,$3,$4,$5,$6,$7,false)', [id, batch.id, item.id, workspace, stage, variant, revision]);
      return { id, key };
    };
    const transcript = { model: 'fixture', segments: [{ start: 0, end: 1, text: 'A fixture speech' }] };
    const speech = await seedTask('transcript', 1, 'succeeded', {});
    const evidence = { analysisEvidence: { audioAnalyzed: true, asrTranscript: transcript, transcript, durationSeconds: 2, transcriptReviewRequired: true } };
    const version = (await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb) RETURNING id', [workspace, speech.id, JSON.stringify(evidence)]))!.rows[0];
    const review = (await query('INSERT INTO fission_transcript_reviews(workspace_id,analysis_task_id,analysis_version_id,transcript,confirmed_by) VALUES($1,$2,$3,$4::jsonb,$5) RETURNING id', [workspace, speech.id, version.id, JSON.stringify(transcript), user]))!.rows[0];
    const seedBoard = async (revision: number) => {
      const board = await seedTask('storyboard', revision, 'succeeded', {});
      const parameters = { renderMode: 'ai-original', analysisTaskId: speech.id, transcriptRevision: review.id,
        sourceContext: { videoId: source }, productBrief: { revision: 'product-revision' },
        aiStructuredOutput: { variants: [{ title: 'Version', shots: [{ visual: 'Fixture' }] }] } };
      await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)', [workspace, board.id, JSON.stringify(parameters)]);
      return board;
    };
    const oldBoard = await seedBoard(1);
    const oldVideo = await seedTask('generate', 1, 'failed', { storyboardTaskId: oldBoard.id }, 1);
    const board = await seedBoard(2);
    let current = await call('GET', path);
    current = await call('POST', path + '/confirm-storyboard', { itemId: item.id, token: current.items[0].storyboardToken });
    const plan = (stage = 'generate') => call('POST', path + '/plan', { stage, itemIds: [item.id], requestKey: randomUUID() });

    await t.test('old failed video is not the current video or a retry candidate', async () => {
      assert.equal(current.items[0].state, 'ready');
      assert.equal(current.items[0].tasks.some((task: any) => task.id === oldVideo.id), false);
      assert.equal((await plan('retry')).specs.length, 0);
      const next = await plan();
      assert.equal(next.specs.length, 1, JSON.stringify(next.skipped));
      assert.equal(next.specs[0].body.parameters.storyboardTaskId, board.id);
      assert.equal(next.specs[0].revision, 2);
      assert.notEqual(next.specs[0].body.idempotencyKey, oldVideo.key);
    });
    await t.test('active and unassociated legacy videos remain conservative blockers', async () => {
      await query("UPDATE generation_tasks SET status='running' WHERE id=$1", [oldVideo.id]);
      assert.equal((await plan()).specs.length, 0);
      await query("UPDATE generation_tasks SET status='failed',parameters='{}'::jsonb WHERE id=$1", [oldVideo.id]);
      current = await call('GET', path);
      assert.equal(current.items[0].tasks.some((task: any) => task.id === oldVideo.id), true);
      assert.equal((await plan()).specs.length, 0);
      await query('UPDATE generation_tasks SET parameters=$2::jsonb WHERE id=$1', [oldVideo.id, JSON.stringify({ storyboardTaskId: oldBoard.id })]);
    });
    await t.test('uncertain provider submission still blocks new-board generation', async () => {
      await query("UPDATE generation_tasks SET error_code='VIDEO_SUBMISSION_UNCERTAIN' WHERE id=$1", [oldVideo.id]);
      assert.equal((await plan()).specs.length, 0);
      const newerOldVideo = await seedTask('generate', 2, 'failed', { storyboardTaskId: oldBoard.id }, 1);
      assert.equal((await plan()).specs.length, 0);
      await query('DELETE FROM fission_batch_tasks WHERE task_id=$1', [newerOldVideo.id]);
      await query('DELETE FROM generation_tasks WHERE id=$1', [newerOldVideo.id]);
      await query('UPDATE generation_tasks SET error_code=NULL WHERE id=$1', [oldVideo.id]);
      await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash) VALUES($1,$2,0,0,$3)', [workspace, oldVideo.id, 'fixture']);
      assert.equal((await plan()).specs.length, 0);
      await query('DELETE FROM fission_original_shots WHERE task_id=$1', [oldVideo.id]);
    });
    await t.test('historical completed output stays accessible without completing the new board', async () => {
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1", [oldVideo.id]);
      const output = randomUUID();
      await query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [output, workspace, product, sourceAsset, 'Old output', JSON.stringify({ generationTaskId: oldVideo.id })]);
      current = await call('GET', path);
      assert.equal(current.items[0].completed, 0);
      assert.equal(current.items[0].state, 'ready');
      assert.ok(current.items[0].outputs.some((entry: any) => entry.id === output));
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1", [oldVideo.id]);
    });
    await t.test('old terminal videos allow protected edits and require reconfirmation', async () => {
      for (const status of ['failed', 'succeeded', 'cancelled']) {
        await query('UPDATE generation_tasks SET status=$2 WHERE id=$1', [oldVideo.id, status]);
        current = await call('GET', path);
        current = await call('PATCH', path + '/items/' + item.id, { revision: current.items[0].revision, count: 2 });
        assert.equal(current.items[0].count, 2);
        assert.equal(current.items[0].storyboardConfirmed, false);
        current = await call('PATCH', path + '/items/' + item.id, { revision: current.items[0].revision, count: 1 });
        current = await call('PATCH', path + '/items/' + item.id, { revision: current.items[0].revision, draft: { requiredFacts: [] } });
        current = await call('PATCH', path + '/items/' + item.id, { revision: current.items[0].revision, draft: { storyboardOutput: current.items[0].draft.storyboardOutput } });
        assert.equal(current.items[0].storyboardConfirmed, false);
      }
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1", [oldVideo.id]);
      current = await call('POST', path + '/confirm-storyboard', { itemId: item.id, token: current.items[0].storyboardToken });
    });
    await t.test('protected edits stay locked for active, current, legacy and uncertain video history', async () => {
      const assertLocked = async () => {
        const before = (await call('GET', path)).items[0];
        for (const change of [{ count: 2 }, { draft: { requiredFacts: [] } }, { draft: { storyboardOutput: before.draft.storyboardOutput } }]) {
          const response = await app.inject({ method: 'PATCH', url: path + '/items/' + item.id, headers: { authorization: 'Bearer ' + token }, payload: { revision: before.revision, ...change } });
          assert.equal(response.statusCode, 409, response.body);
        }
        const after = (await call('GET', path)).items[0];
        assert.equal(after.revision, before.revision);
        assert.equal(after.count, before.count);
        assert.deepEqual(after.draft, before.draft);
      };
      const newer = await seedTask('generate', 2, 'failed', { storyboardTaskId: oldBoard.id }, 1);
      await query("UPDATE generation_tasks SET status='running' WHERE id=$1", [oldVideo.id]);
      await assertLocked();
      await query("UPDATE generation_tasks SET status='failed',error_code='VIDEO_SUBMISSION_UNCERTAIN' WHERE id=$1", [oldVideo.id]);
      await assertLocked();
      await query('UPDATE generation_tasks SET error_code=NULL WHERE id=$1', [oldVideo.id]);
      await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash) VALUES($1,$2,0,0,$3)', [workspace, oldVideo.id, 'fixture']);
      await assertLocked();
      await query("UPDATE fission_original_shots SET provider_job_id='fixture-job' WHERE task_id=$1", [oldVideo.id]);
      await assertLocked();
      assert.equal((await plan()).specs.length, 0, 'a submitted job without its original configuration cannot be bypassed');
      await query('DELETE FROM fission_original_shots WHERE task_id=$1', [oldVideo.id]);
      await query("UPDATE generation_tasks SET parameters='{}'::jsonb WHERE id=$1", [oldVideo.id]);
      await assertLocked();
      await query('UPDATE generation_tasks SET parameters=$2::jsonb WHERE id=$1', [oldVideo.id, JSON.stringify({ storyboardTaskId: board.id })]);
      await assertLocked();
      await query('UPDATE generation_tasks SET parameters=$2::jsonb WHERE id=$1', [oldVideo.id, JSON.stringify({ storyboardTaskId: oldBoard.id })]);
      await query('DELETE FROM fission_batch_tasks WHERE task_id=$1', [newer.id]);
      await query('DELETE FROM generation_tasks WHERE id=$1', [newer.id]);
    });
    await t.test('confirmation queues a fresh task exactly once and same-board failures remain retryable', async () => {
      const next = await plan();
      assert.equal(next.specs.length, 1, JSON.stringify(next.skipped));
      current = await call('POST', path + '/commit', { operationId: next.operationId });
      const video = current.items[0].tasks.find((task: any) => task.stage === 'generate');
      assert.ok(video); assert.notEqual(video.id, oldVideo.id); assert.equal(video.status, 'queued');
      await call('POST', path + '/commit', { operationId: next.operationId });
      const count = (await query("SELECT count(*)::int AS n FROM fission_batch_tasks WHERE batch_id=$1 AND stage='generate'", [batch.id]))!.rows[0];
      assert.equal(count.n, 2);
      assert.equal((await plan()).specs.length, 0);
      await query("UPDATE generation_tasks SET status='failed',error_code='AI_PROVIDER_HTTP_ERROR' WHERE id=$1", [video.id]);
      assert.equal((await plan()).specs.length, 0);
      const retry = await plan('retry');
      assert.equal(retry.specs.length, 1, JSON.stringify(retry.skipped));
      assert.equal(retry.specs[0].retryTaskId, video.id);
      assert.equal(retry.specs[0].body.parameters.storyboardTaskId, board.id);
    });
  } finally {
    await app.close(); await dispose();
    if (redis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = redis;
  }
});
