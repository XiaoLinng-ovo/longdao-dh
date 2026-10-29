import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('three successful five-second video workflows', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const previousRedis = process.env.REDIS_URL, previousBilling = process.env.BILLING_REQUIRE_ACCOUNT;
  delete process.env.REDIS_URL; process.env.BILLING_REQUIRE_ACCOUNT = 'true';
  const app = buildApp(); app.log.level = 'silent';
  async function account(role = 'brand_operator') {
    const id = randomUUID(), workspaceId = randomUUID(), organizationId = randomUUID();
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Trial test']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Trial test']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@trial.invalid', 'Trial test']);
      await c.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
      await c.query('INSERT INTO user_access_policies(user_id) VALUES($1)', [id]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()-interval '1 day')", [organizationId, id]);
    });
    return { id, workspaceId, organizationId, token: (await createSession(id, workspaceId)).token };
  }
  type Account = Awaited<ReturnType<typeof account>>;
  async function call(user: Account, method: 'GET' | 'POST', url: string, payload?: unknown, expected = 200) {
    const result = await app.inject({ method, url, headers: { authorization: 'Bearer ' + user.token }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(result.statusCode, expected, result.body);
    return result.json().data;
  }
  async function task(user: Account, count = 1, key = randomUUID()) {
    return call(user, 'POST', '/api/v1/generation-tasks', { type: 'batch-fission', idempotencyKey: key, parameters: { count, durationSeconds: 180 } }, 201);
  }
  async function usage(user: Account) { return (await call(user, 'GET', '/api/v1/billing')).videoAllowance; }
  async function outputs(user: Account, taskId: string, count: number, duration = 5, assetType = 'video') {
    await withTransaction(async c => {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const asset = (await c.query("INSERT INTO assets(workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,duration_seconds) VALUES($1,'test',$2,$3,$4,100,'ready',$5) RETURNING id", [user.workspaceId, randomUUID(), assetType, assetType === 'video' ? 'video/mp4' : 'image/png', duration])).rows[0];
        ids.push(asset.id);
      }
      await c.query('INSERT INTO generation_versions(workspace_id,task_id,version,output_asset_ids) VALUES($1,$2,1,$3)', [user.workspaceId, taskId, ids]);
      await c.query("UPDATE generation_tasks SET status='succeeded',output_asset_id=$2 WHERE id=$1", [taskId, ids[0] ?? null]);
    });
  }
  try {
    await t.test('new registration gets three free workflows without credits', async () => {
      const response = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'new@trial.invalid', password: 'trial-password' } });
      assert.equal(response.statusCode, 200, response.body);
      const registered = response.json().data;
      const policy = (await query('SELECT video_generation_limit,video_generation_used FROM user_access_policies WHERE user_id=$1', [registered.user.id]))!.rows[0];
      assert.deepEqual(policy, { video_generation_limit: 3, video_generation_used: 0 });
      const headers = { authorization: 'Bearer ' + (await createSession(registered.user.id, registered.workspaceId)).token };
      for (const type of ['frame-analysis', 'storyboard', 'product-video']) {
        const quote = await app.inject({ method: 'POST', url: '/api/v1/billing/quotes', headers, payload: { type } });
        assert.equal(quote.statusCode, 200, quote.body); assert.equal(quote.json().data.required, false);
      }
      const summary = await app.inject({ method: 'GET', url: '/api/v1/billing', headers });
      assert.equal(summary.json().data.freeGeneration, true); assert.equal(summary.json().data.videoAllowance.remaining, 3);
    });
    await t.test('analysis and storyboards do not consume count', async () => {
      const user = await account();
      for (const type of ['frame-analysis', 'storyboard', 'storyboard']) await call(user, 'POST', '/api/v1/generation-tasks', { type, idempotencyKey: randomUUID() }, 201);
      assert.equal((await usage(user)).used, 0); assert.equal((await usage(user)).remaining, 3);
    });
    await t.test('failure, timeout, cancellation and missing/nonvideo outputs do not consume successful count', async () => {
      const user = await account();
      for (const status of ['failed', 'cancelled', 'succeeded']) {
        const created = await task(user, 3);
        assert.equal((await usage(user)).used, 0); assert.equal((await usage(user)).reserved, 3);
        await query('UPDATE generation_tasks SET status=$2,error_code=$3 WHERE id=$1', [created.id, status, 'GENERATION_TIMEOUT']);
        assert.equal((await usage(user)).used, 0); assert.equal((await usage(user)).remaining, 3);
      }
      const created = await task(user); await outputs(user, created.id, 1, 0, 'image');
      assert.equal((await usage(user)).used, 0); assert.equal((await usage(user)).remaining, 3);
    });
    await t.test('successful batches count clips and the fourth video is rejected', async () => {
      const user = await account(), first = await task(user, 2);
      assert.equal(first.parameters.durationSeconds, 5); await outputs(user, first.id, 2);
      assert.equal((await usage(user)).used, 2); assert.equal((await usage(user)).remaining, 1);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1", [first.id]);
      assert.equal((await usage(user)).used, 2);
      const third = await task(user); await outputs(user, third.id, 1);
      assert.equal((await usage(user)).used, 3);
      await call(user, 'POST', '/api/v1/generation-tasks', { type: 'product-video', idempotencyKey: randomUUID() }, 429);
      await call(user, 'POST', '/api/v1/billing/quotes', { type: 'frame-analysis' }, 429);
    });
    await t.test('idempotent repeats, concurrent submissions and retries cannot over-reserve', async () => {
      const user = await account(), key = randomUUID(), first = await task(user, 2, key);
      const again = await call(user, 'POST', '/api/v1/generation-tasks', { type: 'batch-fission', idempotencyKey: key, parameters: { count: 2, durationSeconds: 180 } });
      assert.equal(again.id, first.id); assert.equal((await usage(user)).reserved, 2);
      const responses = await Promise.all([1, 2, 3].map(() => app.inject({ method: 'POST', url: '/api/v1/generation-tasks', headers: { authorization: 'Bearer ' + user.token }, payload: { type: 'product-video', idempotencyKey: randomUUID() } })));
      assert.deepEqual(responses.map(r => r.statusCode).sort(), [201, 429, 429]); assert.equal((await usage(user)).used, 0);
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1", [first.id]); assert.equal((await usage(user)).remaining, 2);
      await query("UPDATE generation_tasks SET status='queued' WHERE id=$1", [first.id]); assert.equal((await usage(user)).reserved, 3);
    });
    await t.test('all ordinary roles get only five seconds and longer/oversized outputs are rejected', async () => {
      for (const role of ['brand_operator', 'creator', 'agency_operator']) {
        const user = await account(role), config = await call(user, 'GET', '/api/v1/fission-pipeline/video-config');
        assert.deepEqual(config.allowedDurations, [5]); assert.equal(config.durationSeconds, 5);
        const created = await task(user);
        await assert.rejects(outputs(user, created.id, 1, 30), /VIDEO_TRIAL_DURATION_INVALID/);
        await assert.rejects(outputs(user, created.id, 2), /VIDEO_GENERATION_QUOTA_EXCEEDED/);
        assert.equal((await usage(user)).used, 0);
      }
    });
    await t.test('late versions settle once; a partial successful batch counts only delivered videos', async () => {
      const user = await account(), created = await task(user, 3);
      await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1", [created.id]); assert.equal((await usage(user)).used, 0);
      await outputs(user, created.id, 1); assert.equal((await usage(user)).used, 1); assert.equal((await usage(user)).remaining, 2);
      await query('UPDATE generation_versions SET output_asset_ids=output_asset_ids WHERE task_id=$1', [created.id]); assert.equal((await usage(user)).used, 1);
    });
    await t.test('administrators are exempt; suspended accounts stay blocked', async () => {
      const user = await account('platform_admin');
      await query('UPDATE user_access_policies SET video_generation_limit=0,video_generation_used=10 WHERE user_id=$1', [user.id]);
      const config = await call(user, 'GET', '/api/v1/fission-pipeline/video-config'); assert.deepEqual(config.allowedDurations, [5, 15, 30, 45, 60, 120, 180]);
      const created = await task(user, 5); assert.equal(created.parameters.durationSeconds, 180); await outputs(user, created.id, 5, 30);
      assert.equal((await query('SELECT video_generation_used FROM user_access_policies WHERE user_id=$1', [user.id]))!.rows[0].video_generation_used, 10);
      assert.equal(await usage(user), null);
      await query("UPDATE billing_accounts SET status='suspended' WHERE organization_id=$1", [user.organizationId]);
      await call(user, 'POST', '/api/v1/billing/quotes', { type: 'product-video' }, 403);
    });
  } finally {
    await app.close();
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
    if (previousBilling === undefined) delete process.env.BILLING_REQUIRE_ACCOUNT; else process.env.BILLING_REQUIRE_ACCOUNT = previousBilling;
    await dispose();
  }
});
