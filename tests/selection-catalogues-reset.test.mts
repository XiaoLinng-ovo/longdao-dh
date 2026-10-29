import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../apps/server/src/app.ts';
import { closeDatabase, withTransaction, query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { searchImportedProducts, importedCategories, importedFilterOptions } from '../apps/server/src/modules/product-selection/providers/imported-product-store.ts';

after(closeDatabase);

test('reset catalogues stay empty, allow fresh imports and do not affect another workspace', { skip: !process.env.DATABASE_URL }, async () => {
  const organizationId = randomUUID(), workspaceId = randomUUID(), otherWorkspaceId = randomUUID(), userId = randomUUID();
  const archivedProductId = randomUUID(), archivedVideoId = randomUUID(), otherVideoId = randomUUID();
  const assetId = randomUUID(), otherAssetId = randomUUID();
  const app = buildApp();
  try {
    await withTransaction(async (client) => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Catalogue reset test']);
      for (const id of [workspaceId, otherWorkspaceId]) {
        await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, organizationId, 'Isolated catalogue test']);
      }
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@test.invalid', 'Catalogue verifier']);
      for (const id of [workspaceId, otherWorkspaceId]) {
        await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, id]);
      }
      await client.query("INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'data-sources',$2::jsonb)", [workspaceId, JSON.stringify({ legacyVideoCatalogueEnabled: false, selectionCollectionResetAt: new Date().toISOString() })]);
      await client.query("INSERT INTO products(id,workspace_id,title,external_platform,external_id,status,metadata) VALUES($1,$2,'Archived fixture','doubao_search','old','archived',$3::jsonb)", [archivedProductId, workspaceId, JSON.stringify({ importedFrom: 'final_products.json' })]);
      for (const [id, scope] of [[assetId, workspaceId], [otherAssetId, otherWorkspaceId]]) {
        await client.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'test',$3,'video','application/octet-stream',0,'pending')", [id, scope, 'catalogue-test/' + id]);
      }
      await client.query('INSERT INTO video_materials(id,workspace_id,asset_id,product_id,title,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [archivedVideoId, workspaceId, assetId, archivedProductId, 'Archived video fixture', JSON.stringify({ archivedAt: new Date().toISOString() })]);
      await client.query('INSERT INTO video_materials(id,workspace_id,asset_id,title) VALUES($1,$2,$3,$4)', [otherVideoId, otherWorkspaceId, otherAssetId, 'Other workspace fixture']);
    });

    const empty = await searchImportedProducts({ workspaceId, page: 1, pageSize: 20 });
    assert.ok(empty, 'A reset list must not return null and trigger an external provider');
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.items, []);
    assert.equal(empty.fallback, false);
    assert.deepEqual(await importedCategories(workspaceId), []);
    assert.deepEqual((await importedFilterOptions(workspaceId))?.industries, []);
    assert.equal(await searchImportedProducts({ workspaceId: otherWorkspaceId, page: 1, pageSize: 20 }), null);
    assert.equal(await importedCategories(otherWorkspaceId), null);
    assert.equal(await importedFilterOptions(otherWorkspaceId), null);

    const session = await createSession(userId, workspaceId), otherSession = await createSession(userId, otherWorkspaceId);
    const list = async (token: string) => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/video-materials', headers: { authorization: 'Bearer ' + token } });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().data;
    };
    const videos = await list(session.token);
    assert.equal(videos.total, 0);
    assert.deepEqual(videos.items, []);
    assert.equal(videos.includeLegacyCatalogue, false);
    const otherVideos = await list(otherSession.token);
    assert.deepEqual(otherVideos.items.map((video: { id: string }) => video.id), [otherVideoId]);
    assert.equal(otherVideos.includeLegacyCatalogue, true);

    const freshProductId = randomUUID(), freshVideoId = randomUUID();
    await query("INSERT INTO products(id,workspace_id,title,external_platform,external_id,metadata) VALUES($1,$2,'Fresh product fixture','doubao_search','fresh',$3::jsonb)", [freshProductId, workspaceId, JSON.stringify({ importedFrom: 'final_products.json' })]);
    await query('INSERT INTO video_materials(id,workspace_id,asset_id,product_id,title,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [freshVideoId, workspaceId, assetId, freshProductId, 'Fresh video fixture', JSON.stringify({ sourceUrl: 'https://www.douyin.com/video/123' })]);
    assert.equal((await searchImportedProducts({ workspaceId, page: 1, pageSize: 20 }))?.total, 1);
    const freshVideos = await list(session.token);
    assert.deepEqual(freshVideos.items.map((video: { id: string }) => video.id), [freshVideoId]);
    assert.equal(freshVideos.includeLegacyCatalogue, false);
  } finally {
    await app.close();
    await withTransaction(async (client) => {
      for (const table of ['video_materials', 'assets', 'products', 'workspace_settings', 'sessions', 'memberships']) {
        await client.query('DELETE FROM ' + table + ' WHERE workspace_id=ANY($1::uuid[])', [[workspaceId, otherWorkspaceId]]);
      }
      await client.query('DELETE FROM workspaces WHERE id=ANY($1::uuid[])', [[workspaceId, otherWorkspaceId]]);
      await client.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
      await client.query('DELETE FROM users WHERE id=$1', [userId]);
    });
  }
});
