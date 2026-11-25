import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('ordinary and administrator accounts can create and load recreation sessions using explicit JSON', {
  skip: !process.env.DATABASE_URL, timeout: 60000,
}, async () => {
  const dispose = await billingTestDatabase();
  const app = buildApp();
  app.log.level = 'silent';
  try {
    const organization = randomUUID(), workspace = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organization, 'Recreation request regression']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, organization, 'Isolated recreation fixture']);
    for (const role of ['brand_operator', 'tenant_admin']) {
      const user = randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', role]);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [user, workspace, role]);
      if(role==='brand_operator')await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[organization,user]);
      const { token } = await createSession(user, workspace);
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'transfer-encoding': 'chunked' };
      const created = await app.inject({ method: 'POST', url: '/api/v1/recreation-sessions', headers, payload: '{}' });
      assert.equal(created.statusCode, 200, created.body);
      const session = created.json().data;
      assert.ok(session.id);
      assert.deepEqual(session.imageAssetIds, []);
      const loaded = await app.inject({ method: 'GET', url: '/api/v1/recreation-sessions/' + session.id, headers: { authorization: 'Bearer ' + token } });
      assert.equal(loaded.statusCode, 200, loaded.body);
      assert.equal(loaded.json().data.name, session.name);
    }
    assert.equal((await query('SELECT count(*)::int AS count FROM recreation_sessions'))!.rows[0].count, 2);
    assert.equal((await query('SELECT count(*)::int AS count FROM generation_tasks'))!.rows[0].count, 0);
  } finally {
    await app.close();
    await dispose();
  }
});
