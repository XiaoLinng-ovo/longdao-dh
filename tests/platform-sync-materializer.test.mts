import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getPool } from '../apps/server/src/infrastructure/postgres.ts';
import { materializePlatformSync } from '../apps/server/src/modules/platform-sync-materializer.ts';

const workspaceId = '20000000-0000-0000-0000-000000000001';

test('platform sync materializes products, materials and metrics inside one transaction', { skip: !process.env.DATABASE_URL }, async () => {
  const pool = getPool();
  assert.ok(pool, 'DATABASE_URL is required');

  const client = await pool.connect();
  const connectionId = '90000000-0000-0000-0000-000000000001';
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO platform_connections (id, workspace_id, source_platform_id, platform_code, display_name, status, auth_state)
       SELECT $1, $2, sp.id, 'douyin', 'platform-sync-materializer-test', 'active', 'authorized'
         FROM source_platforms sp WHERE sp.code='douyin'`,
      [connectionId, workspaceId],
    );

    const input = {
      workspaceId,
      connectionId,
      platformCode: 'douyin',
      products: {
        count: 2,
        products: [
          { externalId: 'test-sync-product-1', name: '同步测试商品 1', platform: 'douyin', price: 9900, status: 'active' },
          { externalId: 'test-sync-product-2', name: '同步测试商品 2', platform: 'douyin', price: 19900, status: 'active' },
        ],
      },
      materials: {
        count: 2,
        materials: [
          { externalId: 'test-sync-material-1', title: '同步测试素材 1', type: 'video', platform: 'douyin', creatorName: '测试达人', views: 100, conversionRate: 1.2, durationSeconds: 10, score: 80, copyrightStatus: 'safe', productExternalId: 'test-sync-product-1' },
          { externalId: 'test-sync-material-2', title: '同步测试素材 2', type: 'video', platform: 'douyin', creatorName: '测试达人', views: 200, conversionRate: 2.3, durationSeconds: 20, score: 90, copyrightStatus: 'review', productExternalId: 'test-sync-product-2' },
        ],
      },
      metrics: {
        metrics: { impressions: 120000, clicks: 4300, orders: 210, gmv: 125000, spend: 21000 },
        periodStart: '2026-09-01',
        periodEnd: '2026-09-14',
      },
    } as const;

    const first = await materializePlatformSync(client, input);
    assert.equal(first.products.imported, 2);
    assert.equal(first.products.updated, 0);
    assert.equal(first.materials.imported, 2);
    assert.equal(first.metrics.imported, 1);

    const storedProducts = await client.query(
      `SELECT id, external_id AS "externalId" FROM products WHERE workspace_id=$1 AND external_platform='douyin' AND external_id LIKE 'test-sync-product-%'`,
      [workspaceId],
    );
    assert.equal(storedProducts.rowCount, 2);

    const storedMaterials = await client.query(
      `SELECT vm.id, vm.product_id AS "productId" FROM video_materials vm
        WHERE vm.workspace_id=$1 AND vm.metadata->>'externalId' LIKE 'test-sync-material-%'`,
      [workspaceId],
    );
    assert.equal(storedMaterials.rowCount, 2);
    assert.ok(storedMaterials.rows.every((row) => row.productId));

    const storedMetrics = await client.query(
      `SELECT metrics, period_start AS "periodStart", period_end AS "periodEnd" FROM platform_metrics WHERE connection_id=$1`,
      [connectionId],
    );
    assert.equal(storedMetrics.rowCount, 1);
    assert.equal(storedMetrics.rows[0].metrics.impressions, 120000);
    assert.equal(storedMetrics.rows[0].metrics.spend, 21000);

    // Idempotent rerun: products update, materials skip, metrics upsert.
    const second = await materializePlatformSync(client, input);
    assert.equal(second.products.imported, 0);
    assert.equal(second.products.updated, 2);
    assert.equal(second.materials.skipped, 2);
    assert.equal(second.metrics.imported, 1);

    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
});
