import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { withTransaction, query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { closeRedis } from '../apps/server/src/infrastructure/redis.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('video connection models are available for autofill without exposing credentials or replacing overrides', {
  skip: !process.env.DATABASE_URL, timeout: 30000,
}, async () => {
  const dispose = await billingTestDatabase();
  const organizationId = randomUUID(), workspaceId = randomUUID(), otherWorkspaceId = randomUUID();
  const userId = randomUUID(), readerId = randomUUID(), configId = randomUUID();

  const app = buildApp();
  try {
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Video config test']);
      for (const id of [workspaceId, otherWorkspaceId]) {
        await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, organizationId, 'Video config test']);
      }
      for (const [id, role] of [[userId, 'platform_admin'], [readerId, 'creator']]) {
        await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@verification.invalid', 'Video config test']);
        await c.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
      }
      for (const [id, workspace, enabled, deleted] of [
        [configId, workspaceId, true, null], [randomUUID(), workspaceId, false, null],
        [randomUUID(), workspaceId, true, new Date()], [randomUUID(), otherWorkspaceId, true, null],
      ]) {
        await c.query('INSERT INTO ai_model_configs(id,workspace_id,name,base_url,api_key,model,enabled,deleted_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [id, workspace, id === configId ? 'Video fixture' : String(id), 'http://127.0.0.1:1', 'never-return-this-secret', 'minimax-h3', enabled, deleted]);
      }
    });
    const admin = await createSession(userId, workspaceId), reader = await createSession(readerId, workspaceId);
    const call = async (method: 'GET' | 'PUT', token: string, payload?: unknown, expected = 200) => {
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
      const path = '/api/v1/fission-pipeline/video-config';
      const res = await app.inject({ method, url: path, headers, ...(payload === undefined ? {} : { payload }) });
      const status = 'statusCode' in res ? res.statusCode : res.status;
      const body = 'body' in res && typeof res.body === 'string' ? res.body : await (res as Response).text();
      assert.equal(status, expected, body);
      assert.ok(!body.includes('never-return-this-secret'));
      return JSON.parse(body).data;
    };
    const initial = await call('GET', admin.token);
    const connections = [{ id: configId, name: 'Video fixture', model: 'minimax-h3' }];
    assert.deepEqual(initial.connections, connections);
    assert.equal(initial.configId, '');
    assert.equal(initial.model, '');
    assert.equal(initial.canEdit, true);
    const durations = [4, 5, 6, 7, 8, 9, 10, 11, 12];
    assert.equal(initial.durationSeconds, 5);
    assert.deepEqual(initial.allowedDurations, durations);
    for (const durationSeconds of durations) {
      await call('PUT', admin.token, { configId, model: 'custom-video', size: '720x1280', durationSeconds });
      const saved = await call('GET', reader.token);
      assert.equal(saved.model, 'custom-video');
      assert.equal(saved.durationSeconds, durationSeconds);
      assert.deepEqual(saved.allowedDurations, durations);
      assert.equal(saved.canEditParameters, true);
      assert.equal((await call('GET', admin.token)).durationSeconds, durationSeconds);
      assert.equal(saved.canEdit, false);
      assert.deepEqual(saved.connections, connections);
    }
    for (const durationSeconds of [3, 13, 15, 30, 45, 60, 120, 180, 4.5]) {
      await call('PUT', admin.token, { configId, model: 'minimax-h3', size: '720x1280', durationSeconds }, 400);
      await call('PUT', reader.token, { size: '720x1280', durationSeconds }, 400);
    }
    for (const durationSeconds of durations) {
      await call('PUT', reader.token, { size: '1280x720', durationSeconds });
      const saved = await call('GET', reader.token);
      assert.equal(saved.durationSeconds, durationSeconds);
      assert.equal(saved.size, '1280x720');
      assert.equal(saved.model, 'custom-video');
    }
    await call('PUT', reader.token, { configId, model: 'minimax-h3', size: '720x1280', durationSeconds: 5 }, 403);
    await query(`UPDATE workspace_settings SET values=jsonb_set(values,'{providers,fission_video,publicConfig,durationSeconds}','30'::jsonb) WHERE workspace_id=$1 AND section='api-credentials'`, [workspaceId]);
    assert.equal((await call('GET', admin.token)).durationSeconds, 5);
    assert.equal((await call('GET', reader.token)).durationSeconds, 5);
    const stored = await query<{ duration: number }>(`SELECT (values #>> '{providers,fission_video,publicConfig,durationSeconds}')::int AS duration FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials'`, [workspaceId]);
    assert.equal(stored?.rows[0]?.duration, 30);
  } finally {
    await app?.close();
    await closeRedis();
    await dispose();
  }
});
