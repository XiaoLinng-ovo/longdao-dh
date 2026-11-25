import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { withTransaction, query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { closeRedis } from '../apps/server/src/infrastructure/redis.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { originalTargetDurations } from '../apps/server/src/infrastructure/original-segmentation.ts';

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
      for (const [id, role] of [[userId, 'platform_admin'], [readerId, 'brand_operator']]) {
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
    const call = async (method: 'GET' | 'PUT' | 'POST', token: string, payload?: unknown, expected = 200, action = 'video-config') => {
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
      const path = '/api/v1/fission-pipeline/' + action;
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
    const durations = originalTargetDurations;
    assert.equal(initial.durationSeconds, 5);
    assert.equal(initial.transitionMode, 'cut');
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
    for (const durationSeconds of [3, 0, 181, 4.5]) {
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
    assert.equal((await call('GET', admin.token)).durationSeconds, 30);
    assert.equal((await call('GET', reader.token)).durationSeconds, 30);
    const stored = await query<{ duration: number }>(`SELECT (values #>> '{providers,fission_video,publicConfig,durationSeconds}')::int AS duration FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials'`, [workspaceId]);
    assert.equal(stored?.rows[0]?.duration, 30);
    const proposal = await call('POST', reader.token, { durationSeconds: 30 }, 200, 'video-plan');
    assert.deepEqual(proposal.segments.map((s: {durationSeconds:number})=>s.durationSeconds), [8,8,7,7]);
    assert.equal(proposal.transitionMode, 'cut');
    assert.equal(proposal.frameConstraints.firstLastFrames, false);
    assert.equal(proposal.frameConstraints.status, 'unverified');
    await call('PUT', reader.token, {size:'1280x720',durationSeconds:30,transitionMode:'tail-reference'});
    assert.equal((await call('GET', reader.token)).transitionMode,'tail-reference');
    await call('PUT', reader.token, {size:'1280x720',durationSeconds:30});
    assert.equal((await call('GET', reader.token)).transitionMode,'tail-reference','omission preserves selection');
    assert.equal((await call('POST', reader.token, {durationSeconds:30},200,'video-plan')).transitionMode,'tail-reference');
    assert.equal((await call('POST', reader.token, {durationSeconds:30,transitionMode:'cut'},200,'video-plan')).transitionMode,'cut');
    assert.equal((await call('GET', reader.token)).transitionMode,'tail-reference','preview never silently changes mode');
    await call('PUT', reader.token, {size:'1280x720',durationSeconds:30,transitionMode:'unsupported'},400);
    await call('PUT', reader.token, {size:'1280x720',durationSeconds:30,transitionMode:'cut'});
    assert.equal((await call('GET', reader.token)).durationSeconds, 30, 'preview never changes settings');
    await call('POST', reader.token, { durationSeconds: 30, model:'seedance-2.0' }, 403, 'video-plan');
    await call('POST', admin.token, { durationSeconds: 15, model:'sora-2' }, 400, 'video-plan');
    const scoped = await call('POST', reader.token, { durationSeconds: 30, workspaceId:otherWorkspaceId }, 200, 'video-plan');
    assert.equal(scoped.model,'custom-video','an injected workspace field cannot change session scope');
    await call('PUT', admin.token, { configId, model:'sora-2', size:'720x1280', durationSeconds:15 }, 400);
    assert.equal((await call('GET', admin.token)).model, 'custom-video', 'failed validation never changes settings');
    await call('PUT', admin.token, { configId, model:'sora-2', size:'720x1280', durationSeconds:16 });
    await call('PUT', reader.token, { size:'720x1280', durationSeconds:30 }, 400);
    const sora = await call('POST', reader.token, { durationSeconds:24 }, 200, 'video-plan');
    assert.deepEqual(sora.segments.map((s: {durationSeconds:number})=>s.durationSeconds), [8,8,8]);
    await call('PUT', admin.token, { configId, model:'seedance-2.0', size:'720x1280', durationSeconds:17 });
    assert.ok((await call('GET', reader.token)).allowedDurations.includes(17), 'preserve non-preset integer targets');
    const taskCount = await query<{count:string}>('SELECT count(*) FROM generation_tasks WHERE workspace_id=$1',[workspaceId]);
    assert.equal(taskCount?.rows[0].count,'0','config and preview create no generation tasks');
    const unauthenticated = await app.inject({method:'POST',url:'/api/v1/fission-pipeline/video-plan',payload:{durationSeconds:30}});
    assert.equal(unauthenticated.statusCode,401);
  } finally {
    await app?.close();
    await closeRedis();
    await dispose();
  }
});
