import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { closeDatabase, getPool, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';

test('asset can be saved to resource center without duplicating the stored file', { timeout: 30000 }, async t => {
  const pool = getPool(); const storage = getObjectStorage();
  if (!pool || !storage.isConfigured()) return t.skip('Requires configured database and object storage');
  const workspaceId = randomUUID(), organizationId = randomUUID(), userId = randomUUID(), assetId = randomUUID();
  const objectKey = `${workspaceId}/resource-center/${assetId}.png`;
  const app = buildApp();
  try {
    await withTransaction(async client => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Resource center test']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Resource center test']);
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, `${userId}@test.invalid`, 'Resource center test']);
      await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, workspaceId]);
      await client.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'test',$3,'image','image/png',1,'ready')", [assetId, workspaceId, objectKey]);
    });
    const session = await createSession(userId, workspaceId); const headers = { authorization: `Bearer ${session.token}` };
    const response = await app.inject({ method: 'POST', url: `/api/v1/assets/${assetId}/resource-center`, headers, payload: { title: '商品图' } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().data.metadata.resourceCenterSaved, true);
    assert.equal(response.json().data.metadata.resourceCenterTitle, '商品图');
    const second = await app.inject({ method: 'POST', url: `/api/v1/assets/${assetId}/resource-center`, headers, payload: { title: '商品图' } });
    assert.equal(second.statusCode, 200);
    const count = await pool.query('SELECT count(*) FROM assets WHERE id=$1', [assetId]);
    assert.equal(Number(count.rows[0].count), 1);
  } finally {
    await app.close();
    await withTransaction(async client => { for (const table of ['assets', 'sessions', 'memberships']) await client.query(`DELETE FROM ${table} WHERE workspace_id=$1`, [workspaceId]); await client.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]); await client.query('DELETE FROM organizations WHERE id=$1', [organizationId]); await client.query('DELETE FROM users WHERE id=$1', [userId]); });
    await closeDatabase();
  }
});
