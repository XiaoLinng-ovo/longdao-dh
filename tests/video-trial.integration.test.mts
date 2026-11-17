import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { reserveTask, requireTaskFunding } from '../apps/server/src/modules/billing/service.js';
import { processGenerationJob } from '../apps/server/src/workers/generation.js';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

test('ordinary generation requires credits with selectable duration and size', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const restoreVerificationSecret = useTestEmailVerificationSecret();
  const previousRedis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const app = buildApp(); app.log.level = 'silent';
  const configPath = 'fission-pipeline/video-config';
  async function call(token: string, method: 'GET' | 'POST' | 'PUT', path: string, payload?: unknown, expected = 200) {
    const result = await app.inject({ method, url: '/api/v1/' + path, headers: { authorization: 'Bearer ' + token }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(result.statusCode, expected, result.body);
    return result.json();
  }
  try {
    const email = 'credit-only@example.test';
    const verificationCode = await createRegistrationVerificationCode(email);
    const response = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password: 'credit-only-password', verificationCode } });
    assert.equal(response.statusCode, 200, response.body);
    const registered = response.json().data;
    const user = { id: registered.user.id, workspaceId: registered.workspaceId };
    const token = (await createSession(user.id, user.workspaceId)).token;
    const adminId = randomUUID();
    const adminWorkspaceId = randomUUID();
    await withTransaction(async c => {
      const { id } = (await c.query("INSERT INTO organizations(name) VALUES('Credit admin test') RETURNING id")).rows[0];
      await c.query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Credit admin test')", [adminWorkspaceId, id]);
      await c.query("INSERT INTO users(id,email,display_name) VALUES($1,'credit-admin@example.test','Admin')", [adminId]);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [adminId, adminWorkspaceId]);
    });
    const admin = (await createSession(adminId, adminWorkspaceId)).token;
    const makeTask = async (status = 'queued', params = {}) => (await query(
      `INSERT INTO generation_tasks(workspace_id,created_by,task_type,status,idempotency_key,parameters)
        VALUES($1,$2,'product-video',$3,$4,$5::jsonb) RETURNING id,parameters`,
      [user.workspaceId, user.id, status, randomUUID(), JSON.stringify(params)]))!.rows[0];
    await t.test('new and historical users have no automatically issued credits', async () => {
      const policy = (await query('SELECT video_generation_limit,video_generation_used FROM user_access_policies WHERE user_id=$1', [user.id]))!.rows[0];
      assert.deepEqual(policy, { video_generation_limit: 0, video_generation_used: 0 });
      await query('UPDATE user_access_policies SET video_generation_limit=3,video_generation_used=1 WHERE user_id=$1', [user.id]);
      const summary = (await call(token, 'GET', 'billing')).data;
      assert.equal(summary.freeGeneration, false); assert.equal(summary.videoAllowance, null); assert.deepEqual(summary.balances, []);
      for (const type of ['frame-analysis', 'storyboard', 'product-video']) {
        const quote = (await call(token, 'POST', 'billing/quotes', { type })).data;
        assert.equal(quote.required, true); assert.equal(quote.available, 0);
        const task = { type, idempotencyKey: randomUUID() };
        assert.equal((await call(token, 'POST', 'generation-tasks', task, 402)).error.code, 'BILLING_QUOTE_REQUIRED');
        assert.equal((await call(token, 'POST', 'generation-tasks', { ...task, quoteId: quote.id }, 402)).error.code, 'INSUFFICIENT_CREDITS');
      }
    });
    await t.test('ordinary writers may save output parameters, not the video model', async () => {
      const config = (await call(token, 'GET', configPath)).data;
      assert.equal(config.canEditParameters, true); assert.equal(config.canEdit, false);
      assert.deepEqual(config.allowedDurations, [5, 15, 30, 45, 60, 120, 180]);
      const settings = { size: '1280x720', durationSeconds: 60 };
      await call(token, 'PUT', configPath, { ...settings, model: 'untrusted' }, 403);
      await call(token, 'PUT', configPath, { ...settings, durationSeconds: 1 }, 400);
      await call(token, 'PUT', configPath, { ...settings, size: '10x10' }, 400);
      await call(token, 'PUT', configPath, settings);
      const saved = (await call(token, 'GET', configPath)).data;
      assert.equal(saved.durationSeconds, 60); assert.equal(saved.size, '1280x720');
    });
    await t.test('old unfunded starts, retries and queued jobs cannot reach the provider', async () => {
      const old = await makeTask('failed');
      assert.equal((await call(token, 'POST', 'generation-tasks/' + old.id + '/retry', {}, 402)).error.code, 'BILLING_QUOTE_REQUIRED');
      const queued = await makeTask();
      assert.equal((await call(admin, 'POST', 'generation-tasks/' + queued.id + '/start', {}, 404)).error.code, 'TASK_NOT_FOUND');
      assert.equal((await call(token, 'POST', 'generation-tasks/' + queued.id + '/start', {}, 403)).error.code, 'FORBIDDEN');
      await processGenerationJob({ data: { taskId: queued.id, workspaceId: user.workspaceId, jobType: 'product-video' }, log: async () => {}, updateProgress: async () => { throw new Error('Worker passed the funding check'); } } as never);
      const row = (await query('SELECT status,error_code FROM generation_tasks WHERE id=$1', [queued.id]))!.rows[0];
      assert.deepEqual(row, { status: 'failed', error_code: 'BILLING_QUOTE_REQUIRED' });
    });
    await t.test('scoped administrator allocation is audited and idempotent, without financial operator rights', async () => {
      const path = 'admin/users/' + user.id + '/credits';
      const grant = { workspaceId: user.workspaceId, credits: 3000, reason: 'Test allocation', idempotencyKey: randomUUID() };
      await call(token, 'POST', path, grant, 403);
      await call(admin, 'GET', 'platform-billing', undefined, 403);
      await call(admin, 'POST', path, { ...grant, workspaceId: adminWorkspaceId }, 403);
      assert.equal((await call(admin, 'POST', path, grant)).data.created, true);
      assert.equal((await call(admin, 'POST', path, grant)).data.created, false);
      await call(admin, 'POST', path, { ...grant, credits: 3001 }, 409);
      assert.equal((await call(token, 'GET', 'billing')).data.balances[0].available, 3000);
    });
    await t.test('credits reserve more than three longer clips under the basic plan', async () => {
      const type = 'batch-fission';
      const parameters = { renderMode: 'ai-original', count: 4, durationSeconds: 60, size: '1280x720' };
      const quote = (await call(token, 'POST', 'billing/quotes', { type, parameters: { ...parameters, durationSeconds: 5, size: '720x1280' } })).data;
      assert.equal(quote.maxCredits, 2400);
      await withTransaction(async c => {
        const task = (await c.query("INSERT INTO generation_tasks(workspace_id,created_by,task_type,idempotency_key,parameters) VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id,parameters", [user.workspaceId, user.id, type, randomUUID(), JSON.stringify(parameters)])).rows[0];
        assert.deepEqual(task.parameters, parameters);
        await assert.rejects(reserveTask(c, user, task.id, { type, parameters: { ...parameters, size: '720x1280' } }, quote.id), { code: 'BILLING_QUOTE_MISMATCH' });
        assert.equal(await reserveTask(c, user, task.id, { type, parameters }, quote.id), true);
        await requireTaskFunding(c, task.id, user.workspaceId);
      });
      const summary = (await call(token, 'GET', 'billing')).data;
      assert.equal(summary.balances[0].available, 600); assert.equal(summary.balances[0].reserved, 2400);
    });
  } finally {
    await app.close(); restoreVerificationSecret();
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
    await dispose();
  }
});
