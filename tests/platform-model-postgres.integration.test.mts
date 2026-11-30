import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { closeDatabase, query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getPlatformCapabilityConfig, readPlatformCapabilities, readPlatformDefaultConfig } from '../apps/server/src/infrastructure/ai-providers/platform-config.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('platform model settings use PostgreSQL exclusively', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const environment = new Map(['REDIS_URL', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL'].map(key => [key, process.env[key]]));
  delete process.env.REDIS_URL;
  for (const key of environment.keys()) if (key !== 'REDIS_URL') process.env[key] = 'obsolete-environment-value';
  const envPath = new URL('../.env', import.meta.url);
  const digest = async () => createHash('sha256').update(await readFile(envPath).catch(error => { if (error.code === 'ENOENT') return Buffer.alloc(0); throw error; })).digest('hex');
  const before = await digest();
  let app = buildApp(); app.log.level = 'silent';
  async function fixture(role: string) {
    const id = randomUUID(), workspaceId = randomUUID(), organizationId = randomUUID();
    await withTransaction(async client => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Postgres model test']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Postgres model test']);
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@model.invalid', 'Postgres model test']);
      await client.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
      if (role === 'platform_admin') await client.query('INSERT INTO platform_administrators(user_id) VALUES($1)', [id]);
    });
    return { id, workspaceId, token: (await createSession(id, workspaceId)).token };
  }
  try {
    const admin = await fixture('platform_admin'), user = await fixture('brand_operator');
    const endpoint = '/api/v1/admin/ai-config';
    const payload = { baseUrl: 'https://database-model.invalid/v1', apiKey: 'private-postgres-key', model: 'database-model', enabled: true };
    const call = (method: 'GET' | 'PUT', url: string, body?: unknown, token = admin.token) => app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(body === undefined ? {} : { payload: body }) });
    await t.test('environment values do not initialize missing database settings', async () => {
      assert.deepEqual(await readPlatformDefaultConfig(), { baseUrl: '', apiKey: null, model: null, enabled: false });
      assert.equal(await getPlatformCapabilityConfig('transcription'), null);
    });
    await t.test('only platform administrators can save defaults', async () => {
      assert.equal((await call('PUT', endpoint, payload, user.token)).statusCode, 403);
      assert.equal((await readPlatformDefaultConfig()).enabled, false);
    });
    await t.test('saving persists to PostgreSQL without changing env files or variables', async () => {
      const response = await call('PUT', endpoint, payload);
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(await readPlatformDefaultConfig(), payload);
      const read = await call('GET', endpoint);
      assert.equal(read.statusCode, 200, read.body);
      assert.equal(read.json().data.model, payload.model);
      assert.equal(read.json().data.hasApiKey, true);
      assert.ok(!read.body.includes(payload.apiKey));
      assert.equal(process.env.OPENAI_MODEL, 'obsolete-environment-value');
      assert.equal(await digest(), before);
      assert.equal((await query("SELECT count(*)::int count FROM audit_logs WHERE action='admin.ai_config.update'"))!.rows[0].count, 1);
    });
    await t.test('fresh application and database connections retain saved settings and blank keys preserve secrets', async () => {
      await app.close(); await closeDatabase();
      app = buildApp(); app.log.level = 'silent';
      const read = await call('GET', endpoint);
      assert.equal(read.statusCode, 200, read.body);
      assert.equal(read.json().data.model, payload.model);
      const response = await call('PUT', endpoint, { ...payload, model: 'updated-model', apiKey: '' });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal((await readPlatformDefaultConfig()).apiKey, payload.apiKey);
      assert.equal((await readPlatformDefaultConfig()).model, 'updated-model');
      const source = await query<{ id: string }>('INSERT INTO ai_model_configs(workspace_id,name,base_url,api_key,model) VALUES($1,$2,$3,$4,$5) RETURNING id', [admin.workspaceId, 'Database source', payload.baseUrl, payload.apiKey, payload.model]);
      const saved = await call('PUT', '/api/v1/admin/ai-capabilities/transcription', { enabled: true, sourceConfigId: source!.rows[0].id });
      assert.equal(saved.statusCode, 200, saved.body);
      await closeDatabase();
      assert.equal((await getPlatformCapabilityConfig('transcription'))?.model, payload.model);
      assert.equal(await digest(), before);
    });
    await t.test('missing or unavailable database never falls back to environment settings', async () => {
      await closeDatabase();
      const url = process.env.DATABASE_URL;
      try {
        delete process.env.DATABASE_URL;
        for (const read of [readPlatformDefaultConfig, readPlatformCapabilities]) {
          await assert.rejects(() => read(), { code: 'PLATFORM_AI_DATABASE_REQUIRED' });
        }
        process.env.DATABASE_URL = 'postgres://invalid:invalid@127.0.0.1:1/invalid?connect_timeout=1';
        await assert.rejects(() => readPlatformDefaultConfig());
        await assert.rejects(() => readPlatformCapabilities());
      } finally { await closeDatabase(); process.env.DATABASE_URL = url; }
    });
  } finally {
    await app.close();
    await dispose();
    for (const [key, value] of environment) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
