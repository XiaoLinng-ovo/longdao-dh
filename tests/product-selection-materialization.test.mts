import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

import { closeDatabase, getPool } from '../apps/server/src/infrastructure/postgres.ts';
import { materializeSelectionProducts, type SelectionMaterializationDependencies } from '../apps/server/src/modules/product-selection/persistence.ts';
import type { ProductSelectionProduct } from '../apps/server/src/modules/product-selection/types.ts';

function product(id: string, workspaceId: string, overrides: Partial<ProductSelectionProduct> = {}): ProductSelectionProduct {
  return {
    id,
    workspaceId,
    title: `选品物化测试-${id}`,
    categoryPath: ['办公', '办公设备'],
    categoryIds: ['category-office'],
    industry: '办公',
    price: 99.9,
    gmv: 120000,
    sales: 30,
    commissionRate: 0.2,
    settlement: 10,
    conversionRate: 0.05,
    growth: 0.1,
    roi: 2.5,
    score: 88,
    imageUrl: 'https://img.example.test/product.png',
    source: 'mock',
    rank: 1,
    tags: ['测试'],
    metrics: { views: 1000 },
    metadata: { dataPeriod: '近30天' },
    ...overrides,
  };
}

async function withRollbackFixture(
  run: (client: PoolClient, workspaceId: string) => Promise<void>,
): Promise<void> {
  const pool = getPool();
  assert.ok(pool, '需要 DATABASE_URL');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const organizationId = randomUUID();
    const workspaceId = randomUUID();
    await client.query(
      'INSERT INTO organizations (id, name) VALUES ($1, $2)',
      [organizationId, `选品物化测试组织-${randomUUID()}`],
    );
    await client.query(
      'INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, $3)',
      [workspaceId, organizationId, `选品物化测试工作区-${randomUUID()}`],
    );
    await run(client, workspaceId);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

function savepointTransaction(client: PoolClient): NonNullable<SelectionMaterializationDependencies['withTransaction']> {
  let sequence = 0;
  return async <T>(callback: (client: PoolClient) => Promise<T>): Promise<T> => {
    const savepoint = `materialize_test_${sequence++}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      const result = await callback(client);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    }
  };
}

after(async () => {
  await closeDatabase();
});

test(
  '选品物化：单条商品失败时其它商品仍成功提交，失败项只保留外部 ID',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withRollbackFixture(async (client, workspaceId) => {
      const first = product(`materialize-ok-a-${randomUUID()}`, workspaceId, { rank: 1 });
      const failed = product(`materialize-fail-${randomUUID()}`, workspaceId, {
        rank: 2,
        metadata: { bad: 1n },
      });
      const last = product(`materialize-ok-b-${randomUUID()}`, workspaceId, { rank: 3 });

      const result = await materializeSelectionProducts(
        workspaceId,
        [first, failed, last],
        { withTransaction: savepointTransaction(client) },
      );

      assert.equal(result.status, 'partial_failure');
      assert.equal(result.items.length, 2);
      assert.equal(result.failures.length, 1);
      assert.equal(result.failures[0]?.item.id, failed.id);
      assert.equal(result.failures[0]?.item.workspaceId, workspaceId);
      assert.equal(result.failures[0]?.errorCode, 'PRODUCT_MATERIALIZATION_FAILED');
      assert.notEqual(result.items[0]?.id, first.id);
      assert.notEqual(result.items[1]?.id, last.id);

      for (const item of result.items) {
        assert.match(item.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
        const stored = await client.query<{ id: string }>(
          'SELECT id FROM products WHERE id = $1 AND workspace_id = $2',
          [item.id, workspaceId],
        );
        assert.equal(stored.rowCount, 1, '成功项必须能在数据库中 SELECT 到');
        const metrics = await client.query(
          'SELECT id FROM product_metrics WHERE product_id = $1 AND workspace_id = $2',
          [item.id, workspaceId],
        );
        assert.equal(metrics.rowCount, 1, '成功项必须同时写入 product_metrics');
      }

      const failedRow = await client.query(
        'SELECT id FROM products WHERE workspace_id = $1 AND external_id = $2',
        [workspaceId, failed.id],
      );
      assert.equal(failedRow.rowCount, 0, '失败项不得出现伪造的 products 记录');
      assert.ok(result.failures[0]?.message);
    });
  },
);
