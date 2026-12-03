import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { closeRedis } from '../apps/server/src/infrastructure/redis.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('video-plan endpoint returns exact fast-cut proposals for the bound enterprise model without generating tasks', {
  skip: !process.env.DATABASE_URL, timeout: 60000,
}, async () => {
  const dispose = await billingTestDatabase();
  const org = randomUUID(), workspace = randomUUID(), user = randomUUID(), config = randomUUID();
  const app = buildApp();app.log.level = 'silent';
  try {
    await withTransaction(async client => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Fast-cut test']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Fast-cut test']);
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@fixture.invalid', 'Fast-cut user']);
      await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, workspace]);
      await client.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '1 month')", [org, user]);
      await client.query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)', [org]);
      await client.query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret,enabled) VALUES($1,$2,'Fast-cut fixture','gateway/custom-video',$3::jsonb,true)", [config, org, JSON.stringify(encryptSecret('fixture-key-never-used'))]);
      await client.query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_generation',$2)", [org, config]);
    });
    const { token } = await createSession(user, workspace);
    const request = (payload: unknown, authenticated = true) => app.inject({ method: 'POST', url: '/api/v1/fission-pipeline/video-plan',
      headers: authenticated ? { authorization: 'Bearer ' + token } : {}, payload });
    for (const [durationSeconds, expected] of [[5, [5]], [8, [8]]] as const) {
      const response = await request({ durationSeconds });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json().data.segments.map(segment => segment.durationSeconds), expected);
      assert.equal(response.json().data.transitionMode, 'cut');
    }
    await query("UPDATE enterprise_ai_configs SET model='seedance-2.0' WHERE id=$1", [config]);
    const seedance = await request({ durationSeconds: 8 });
    assert.equal(seedance.statusCode, 200, seedance.body);
    assert.deepEqual(seedance.json().data.segments.map(segment => segment.durationSeconds), [8]);
    assert.equal((await request({ durationSeconds: 8, model: 'gateway/custom-video' })).statusCode, 403);
    assert.equal((await request({ durationSeconds: 8 }, false)).statusCode, 401);
    assert.equal((await query('SELECT count(*)::int count FROM generation_tasks WHERE workspace_id=$1', [workspace]))!.rows[0].count, 0);
  } finally { await app.close();await closeRedis();await dispose(); }
});
