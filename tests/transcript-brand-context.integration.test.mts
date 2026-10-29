import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { loadGenerationContext } from '../apps/server/src/workers/generation.ts';
import { query, closeDatabase, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';

test('proofreading context includes imported or linked brand and resolves video products within the workspace', {
  skip: !process.env.DATABASE_URL, timeout: 30000,
}, async () => {
  const organizationId = randomUUID(), workspaceId = randomUUID(), otherWorkspaceId = randomUUID();
  const brandId = randomUUID(), productId = randomUUID(), videoId = randomUUID(), assetId = randomUUID();
  try {
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Brand context test']);
      for (const id of [workspaceId, otherWorkspaceId]) {
        await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, organizationId, 'Brand context test']);
      }
      await c.query('INSERT INTO brands(id,name) VALUES($1,$2)', [brandId, '三资堂']);
      await c.query('INSERT INTO products(id,workspace_id,brand_id,title,category_path) VALUES($1,$2,$3,$4,$5)',
        [productId, workspaceId, brandId, '噗噗高光棒', ['彩妆', '高光']]);
      await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','fixture.mp4','video','video/mp4',1,'ready')",
        [assetId, workspaceId]);
      await c.query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)',
        [videoId, workspaceId, productId, assetId, '源视频']);
    });
    const direct = await loadGenerationContext({ workspaceId, productId });
    assert.equal(direct.product?.brand, '三资堂');
    assert.equal(direct.product?.title, '噗噗高光棒');
    assert.deepEqual(direct.product?.categoryPath, ['彩妆', '高光']);
    const fromVideo = await loadGenerationContext({ workspaceId, videoId });
    assert.equal(fromVideo.product?.id, productId);
    assert.equal(fromVideo.product?.brand, '三资堂');
    assert.equal((await loadGenerationContext({ workspaceId: otherWorkspaceId, productId })).product, null);
    const foreignVideo = await loadGenerationContext({ workspaceId: otherWorkspaceId, videoId });
    assert.equal(foreignVideo.product, null);
    assert.equal(foreignVideo.video, null);
    for (const [metadata, expected] of [
      [{ brand: '花西子', rawCollection: { brand: '其他品牌' } }, '花西子'],
      [{ brand: ' ', rawCollection: { brand: '三资堂' } }, '三资堂'],
      [{ brand: '', rawCollection: { brand: '' } }, '三资堂'],
    ] as const) {
      await query('UPDATE products SET metadata=$2::jsonb WHERE id=$1', [productId, JSON.stringify(metadata)]);
      assert.equal((await loadGenerationContext({ workspaceId, productId })).product?.brand, expected);
    }
  } finally {
    await withTransaction(async c => {
      await c.query('DELETE FROM video_materials WHERE workspace_id=$1', [workspaceId]);
      await c.query('DELETE FROM assets WHERE workspace_id=$1', [workspaceId]);
      await c.query('DELETE FROM products WHERE workspace_id=$1', [workspaceId]);
      await c.query('DELETE FROM brands WHERE id=$1', [brandId]);
      await c.query('DELETE FROM workspaces WHERE id=ANY($1::uuid[])', [[workspaceId, otherWorkspaceId]]);
      await c.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
    });
    await closeDatabase();
  }
});
