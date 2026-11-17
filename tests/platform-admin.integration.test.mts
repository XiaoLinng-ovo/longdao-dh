import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getConfiguredAiProvider } from '../apps/server/src/infrastructure/ai-providers/configured-provider.js';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

test('registration and platform administration', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const restoreVerificationSecret = useTestEmailVerificationSecret();
  const previousRedis = process.env.REDIS_URL;
  const previousBilling = process.env.BILLING_REQUIRE_ACCOUNT;
  delete process.env.REDIS_URL;
  process.env.BILLING_REQUIRE_ACCOUNT = 'false';
  const app = buildApp();
  app.log.level = 'silent';
  async function fixture(role = 'brand_operator') {
    const id = randomUUID(), workspaceId = randomUUID(), organizationId = randomUUID();
    await withTransaction(async client => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Admin test']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Admin test']);
      await client.query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)', [id, `${id}@admin.invalid`, 'Admin test', 'sha256$' + createHash('sha256').update('test-password').digest('hex')]);
      await client.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
    });
    return { id, workspaceId, token: (await createSession(id, workspaceId)).token };
  }
  type User = Awaited<ReturnType<typeof fixture>>;
  async function call(user: User | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown, status = 200) {
    const response = await app.inject({ method, url, headers: user ? { authorization: `Bearer ${user.token}` } : {}, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, status, response.body);
    return response.json().data;
  }
  async function used(user: User) {
    return (await query('SELECT video_generation_used AS used FROM user_access_policies WHERE user_id=$1', [user.id]))!.rows[0].used;
  }
  try {
    const admin = await fixture('platform_admin'), user = await fixture();
    await t.test('admin endpoints reject anonymous and ordinary users', async () => {
      await call(null, 'GET', '/api/v1/admin/users', undefined, 401);
      await call(user, 'GET', '/api/v1/admin/users', undefined, 403);
      await call(user, 'PATCH', `/api/v1/admin/users/${user.id}`, { videoGenerationLimit: null }, 403);
      await call(user, 'GET', '/api/v1/admin/ai-config', undefined, 403);
      await call(user, 'PUT', '/api/v1/admin/ai-config', { baseUrl: 'https://example.invalid', model: 'test' }, 403);
    });
    await t.test('email-verified registration grants no admin role', async () => {
      const email = 'direct@admin.invalid';
      const verificationCode = await createRegistrationVerificationCode(email);
      const payload = { email, password: 'test-password', verificationCode };
      const created = await call(null, 'POST', '/api/auth/register', payload);
      const membership = (await query('SELECT role FROM memberships WHERE user_id=$1', [created.user.id]))!.rows[0];
      assert.equal(membership.role, 'brand_operator');
      await call(null, 'POST', '/api/auth/register', payload, 409);
      await call(null, 'POST', '/api/auth/register', { email: 'short@admin.invalid', password: 'short', verificationCode: '123456' }, 400);
      const list = await call(admin, 'GET', '/api/v1/admin/users');
      assert.ok(list.items.some((entry: { id: string }) => entry.id === created.user.id));
    });
    await t.test('quota configuration preserves null, zero and omitted values', async () => {
      const endpoint = `/api/v1/admin/users/${user.id}`;
      assert.equal((await call(admin, 'PATCH', endpoint, { videoGenerationLimit: 0 })).videoGenerationLimit, 0);
      assert.equal((await call(admin, 'PATCH', endpoint, { canGenerateVideo: true })).videoGenerationLimit, 0);
      assert.equal((await call(admin, 'PATCH', endpoint, { videoGenerationLimit: null })).videoGenerationLimit, null);
      await call(admin, 'PATCH', endpoint, { videoGenerationLimit: -1 }, 400);
      await call(admin, 'PATCH', `/api/v1/admin/users/${admin.id}`, { status: 'suspended' }, 400);
      await call(admin, 'PATCH', `/api/v1/admin/users/${admin.id}`, { canUsePlatform: false }, 400);
    });
    await t.test('batch quota counts videos, excludes scripts, and is idempotent', async () => {
      await call(admin, 'PATCH', `/api/v1/admin/users/${user.id}`, { videoGenerationLimit: 3, videoGenerationUsed: 0 });
      const payload = { type: 'batch-fission', parameters: { count: 2 }, idempotencyKey: randomUUID() };
      const task = await call(user, 'POST', '/api/v1/generation-tasks', payload, 201);
      assert.equal(await used(user), 0);
      assert.equal((await call(user, 'POST', '/api/v1/generation-tasks', payload)).id, task.id);
      assert.equal(await used(user), 0);
      await call(user, 'POST', '/api/v1/generation-tasks', { type: 'storyboard', idempotencyKey: randomUUID() }, 201);
      assert.equal(await used(user), 0);
      await call(user, 'POST', '/api/v1/generation-tasks', { ...payload, idempotencyKey: randomUUID() }, 429);
      await call(user, 'POST', '/api/v1/generation-tasks', { type: 'product-video', productId: randomUUID(), idempotencyKey: randomUUID() }, 404);
      assert.equal(await used(user), 0);
      await call(user, 'POST', '/api/v1/generation-tasks', { type: 'product-video', idempotencyKey: randomUUID() }, 201);
      assert.equal(await used(user), 0);
      for (const count of [0, -1, 1.5, '2', 21]) {
        await call(user, 'POST', '/api/v1/generation-tasks', { ...payload, parameters: { count }, idempotencyKey: randomUUID() }, 400);
      }
      await query("UPDATE generation_tasks SET status='failed' WHERE created_by=$1 AND status IN ('queued','running')", [user.id]);
    });
    await t.test('concurrent requests cannot exceed the last remaining video', async () => {
      await call(admin, 'PATCH', `/api/v1/admin/users/${user.id}`, { videoGenerationLimit: 1, videoGenerationUsed: 0 });
      const responses = await Promise.all([0, 1, 2].map(() => app.inject({ method: 'POST', url: '/api/v1/generation-tasks', headers: { authorization: `Bearer ${user.token}` }, payload: { type: 'product-video', idempotencyKey: randomUUID() } })));
      assert.deepEqual(responses.map(response => response.statusCode).sort(), [201, 429, 429]);
      assert.equal(await used(user), 0);
      await query("UPDATE generation_tasks SET status='failed' WHERE created_by=$1 AND status IN ('queued','running')", [user.id]);
    });
    await t.test('disabled generation blocks new tasks and retry/start commands', async () => {
      await call(admin, 'PATCH', `/api/v1/admin/users/${user.id}`, { videoGenerationLimit: null, videoGenerationUsed: 0 });
      const task = await call(user, 'POST', '/api/v1/generation-tasks', { type: 'product-video', idempotencyKey: randomUUID() }, 201);
      await call(admin, 'PATCH', `/api/v1/admin/users/${user.id}`, { canGenerateVideo: false });
      await call(user, 'POST', '/api/v1/generation-tasks', { type: 'product-video', idempotencyKey: randomUUID() }, 403);
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1", [task.id]);
      await call(user, 'POST', `/api/v1/generation-tasks/${task.id}/retry`, {}, 403);
      await call(admin, 'PATCH', `/api/v1/admin/users/${admin.id}`, { canGenerateVideo: false });
      const adminTaskId = randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,idempotency_key,created_by) VALUES($1::uuid,$2,'product-video',$1::text,$3)", [adminTaskId, admin.workspaceId, admin.id]);
      await call(admin, 'POST', `/api/v1/generation-tasks/${adminTaskId}/start`, {}, 403);
      await call(admin, 'PATCH', `/api/v1/admin/users/${admin.id}`, { canGenerateVideo: true });
      await call(admin, 'PATCH', `/api/v1/admin/users/${user.id}`, { canGenerateVideo: true, videoGenerationUsed: 0 });
      assert.equal(await used(user), 0);
    });
    await t.test('suspension and platform access revoke existing sessions immediately', async () => {
      for (const denied of [{ status: 'suspended' }, { canUsePlatform: false }]) {
        const subject = await fixture();
        await call(admin, 'PATCH', `/api/v1/admin/users/${subject.id}`, denied);
        await call(subject, 'GET', '/api/auth/me', undefined, 401);
        const payload = { email: `${subject.id}@admin.invalid`, password: 'test-password' };
        await call(null, 'POST', '/api/auth/login', payload, 403);
        await call(admin, 'PATCH', `/api/v1/admin/users/${subject.id}`, { status: 'active', canUsePlatform: true });
        await call(null, 'POST', '/api/auth/login', payload);
        await call(subject, 'GET', '/api/auth/me', undefined, 401);
      }
    });
    await t.test('platform model configuration validates URLs and keys without exposing secrets', async () => {
      const endpoint = '/api/v1/admin/ai-config';
      const payload = { baseUrl: 'https://example.invalid/v1', model: 'platform-model', enabled: true };
      await call(admin, 'PUT', endpoint, payload, 400);
      for (const baseUrl of ['file:///tmp/model', 'https://user:pass@example.invalid', 'https://example.invalid?key=secret']) {
        await call(admin, 'PUT', endpoint, { ...payload, baseUrl, apiKey: 'sk-test-secret-1234' }, 400);
      }
      await call(admin, 'PUT', endpoint, { ...payload, apiKey: 'sk-test-secret-1234' });
      await call(admin, 'PUT', endpoint, { ...payload, apiKey: '' });
      const config = await call(admin, 'GET', endpoint);
      assert.equal(config.hasApiKey, true);
      assert.ok(config.apiKeyMasked.includes('****'));
      assert.ok(!JSON.stringify(config).includes('sk-test-secret-1234'));
      assert.equal((await query('SELECT api_key FROM platform_ai_config'))!.rows[0].api_key, 'sk-test-secret-1234');
    });
    await t.test('platform key and model reach the upstream; disabling restores workspace config', async () => {
      let received: { authorization?: string; model?: string } = {};
      const upstream = createServer(async (request, response) => {
        let body = '';
        for await (const chunk of request) body += chunk;
        received = { authorization: request.headers.authorization, model: JSON.parse(body).model };
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ id: 'test-request', choices: [{ message: { content: '{"ok":true}' } }] }));
      });
      await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
      try {
        const address = upstream.address();
        assert.ok(address && typeof address !== 'string');
        const baseUrl = `http://127.0.0.1:${address.port}/v1`;
        await query('INSERT INTO ai_model_configs(workspace_id,name,base_url,api_key,model,is_default) VALUES($1,$2,$3,$4,$5,true)', [user.workspaceId, 'Workspace model', baseUrl, 'workspace-key', 'workspace-model']);
        await call(admin, 'PUT', '/api/v1/admin/ai-config', { baseUrl, model: 'platform-model', enabled: true });
        const configured = await getConfiguredAiProvider(user.workspaceId);
        assert.equal(configured?.model, 'platform-model');
        const result = await configured!.provider.generate({ workspaceId: user.workspaceId, taskId: randomUUID(), taskType: 'storyboard', provider: 'openai-compatible', model: configured!.model, inputReferences: {}, parameters: {} });
        assert.equal(result.status, 'succeeded');
        assert.deepEqual(received, { authorization: 'Bearer sk-test-secret-1234', model: 'platform-model' });
        await call(admin, 'PUT', '/api/v1/admin/ai-config', { baseUrl, model: 'platform-model', enabled: false });
        assert.equal((await getConfiguredAiProvider(user.workspaceId))?.model, 'workspace-model');
      } finally {
        await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
      }
    });
  } finally {
    await app.close();
    await dispose();
    restoreVerificationSecret();
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
    if (previousBilling === undefined) delete process.env.BILLING_REQUIRE_ACCOUNT; else process.env.BILLING_REQUIRE_ACCOUNT = previousBilling;
  }
});
