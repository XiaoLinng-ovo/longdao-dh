import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('admin users exclude historical memberships and keep workspace and role together', { skip: !process.env.DATABASE_URL, timeout: 90000 }, async () => {
  const dispose = await billingTestDatabase();
  const app = buildApp();
  app.log.level = 'silent';
  try {
    const admin = randomUUID(), user = randomUUID();
    const oldOrg = randomUUID(), newOrg = randomUUID();
    const oldWorkspace = randomUUID(), newWorkspace = randomUUID(), disabledWorkspace = randomUUID();
    await query("INSERT INTO users(id,email,display_name) VALUES($1,'admin@membership.test','Admin'),($2,'user@membership.test','User')", [admin, user]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [admin]);
    await query("INSERT INTO organizations(id,name) VALUES($1,'Old enterprise'),($2,'New enterprise')", [oldOrg, newOrg]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$4,'Old workspace'),($2,$5,'New workspace'),($3,$5,'Disabled workspace')", [oldWorkspace, newWorkspace, disabledWorkspace, oldOrg, newOrg]);
    await query("INSERT INTO memberships(user_id,workspace_id,role,status,created_at) VALUES($1,$2,'tenant_admin','active',now()-interval '2 days'),($1,$3,'agency_operator','disabled',now()-interval '1 day')", [user, oldWorkspace, disabledWorkspace]);
    const token = (await createSession(admin, null)).token;
    async function call(method: 'GET' | 'PATCH', payload?: unknown) {
      const response = await app.inject({ method, url: method === 'GET' ? '/api/v1/admin/users' : '/api/v1/admin/users/' + user, headers: { authorization: 'Bearer ' + token }, ...(payload ? { payload } : {}) });
      assert.equal(response.statusCode, 200, response.body);
      const data = response.json().data;
      return method === 'GET' ? data.items.find((item: { id: string }) => item.id === user) : data;
    }
    assert.equal((await call('GET')).workspaceId, oldWorkspace);
    await query("UPDATE memberships SET status='removed' WHERE user_id=$1 AND workspace_id=$2", [user, oldWorkspace]);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, newWorkspace]);
    for (const row of [await call('GET'), await call('PATCH', { canGenerateVideo: true })]) {
      assert.equal(row.workspaceId, newWorkspace);
      assert.equal(row.workspaceName, 'New workspace');
      assert.equal(row.role, 'brand_operator');
    }
    // Even an inconsistent active membership must not expose a suspended enterprise.
    await query("UPDATE memberships SET status='active' WHERE user_id=$1 AND workspace_id=$2", [user, oldWorkspace]);
    await query("UPDATE organizations SET status='suspended' WHERE id=$1", [oldOrg]);
    assert.equal((await call('GET')).workspaceId, newWorkspace);
    await query("UPDATE memberships SET status='removed' WHERE user_id=$1 AND workspace_id=$2", [user, newWorkspace]);
    const unassigned = await call('GET');
    assert.equal(unassigned.workspaceId, null);
    assert.equal(unassigned.workspaceName, null);
    assert.equal(unassigned.role, 'brand_operator');
  } finally {
    await app.close();
    await dispose();
  }
});
