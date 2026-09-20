import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { closeDatabase, getPool } from '../apps/server/src/infrastructure/postgres.ts';
import {
  materializeOrdersAndAttribution,
  resolveAttributionWindow,
} from '../apps/server/src/modules/order-sync.ts';

type Fixture = {
  workspaceId: string;
  connectionId: string;
  platformCode: string;
  productExternalId: string;
  materialExternalId: string;
  campaignExternalId: string;
};

async function withTransaction<T>(fn: (client: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const pool = getPool();
  assert.ok(pool, '需要 DATABASE_URL');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('ROLLBACK');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function createFixture(client: import('pg').PoolClient, options?: {
  clickWindowDays?: number;
  viewWindowDays?: number;
}): Promise<Fixture> {
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const platformCode = `order-sync-test-${randomUUID()}`;
  const productExternalId = `product-${randomUUID()}`;
  const materialExternalId = `material-${randomUUID()}`;
  const campaignExternalId = `campaign-${randomUUID()}`;
  const connectionId = randomUUID();

  await client.query(
    `INSERT INTO organizations (id, name) VALUES ($1, $2)`,
    [organizationId, `order-sync-org-${randomUUID()}`],
  );
  await client.query(
    `INSERT INTO workspaces (id, organization_id, name, attribution_click_window_days, attribution_view_window_days)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      workspaceId,
      organizationId,
      `order-sync-workspace-${randomUUID()}`,
      options?.clickWindowDays ?? 7,
      options?.viewWindowDays ?? 1,
    ],
  );

  const productId = randomUUID();
  await client.query(
    `INSERT INTO products (id, workspace_id, external_platform, external_id, title)
     VALUES ($1, $2, $3, $4, $5)`,
    [productId, workspaceId, platformCode, productExternalId, '订单同步测试商品'],
  );

  const assetId = randomUUID();
  await client.query(
    `INSERT INTO assets (id, workspace_id, storage_provider, bucket, object_key, asset_type, mime_type, byte_size, status)
     VALUES ($1, $2, 'minio', 'test-bucket', $3, 'video', 'video/mp4', 1024, 'ready')`,
    [assetId, workspaceId, `order-sync-asset-${randomUUID()}`],
  );

  const materialId = randomUUID();
  await client.query(
    `INSERT INTO video_materials (id, workspace_id, product_id, asset_id, title, source_platform, review_status, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, 'approved', $7::jsonb)`,
    [
      materialId,
      workspaceId,
      productId,
      assetId,
      '订单同步测试素材',
      platformCode,
      JSON.stringify({ externalId: materialExternalId }),
    ],
  );

  const campaignId = randomUUID();
  await client.query(
    `INSERT INTO campaigns (id, workspace_id, product_id, video_id, name, status, platform_code, metadata)
     VALUES ($1, $2, $3, $4, $5, 'active', $6, $7::jsonb)`,
    [
      campaignId,
      workspaceId,
      productId,
      materialId,
      '订单同步测试计划',
      platformCode,
      JSON.stringify({ platform: { externalCampaignId: campaignExternalId } }),
    ],
  );

  await client.query(
    `INSERT INTO source_platforms (code, name, status)
     VALUES ($1, $2, 'active')
     ON CONFLICT (code) DO NOTHING`,
    [platformCode, `订单同步测试平台-${randomUUID()}`],
  );
  const sourcePlatform = await client.query<{ id: string }>(
    `SELECT id FROM source_platforms WHERE code=$1`,
    [platformCode],
  );
  await client.query(
    `INSERT INTO platform_connections
       (id, workspace_id, source_platform_id, platform_code, display_name, status, auth_state)
     VALUES ($1, $2, $3, $4, $5, 'active', 'authorized')`,
    [connectionId, workspaceId, sourcePlatform.rows[0]!.id, platformCode, '订单同步测试连接'],
  );

  return {
    workspaceId,
    connectionId,
    platformCode,
    productExternalId,
    materialExternalId,
    campaignExternalId,
  };
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

after(async () => {
  await closeDatabase();
});

test(
  '点击归因：7 天窗口内命中商品、计划与素材',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withTransaction(async (client) => {
      const fixture = await createFixture(client);
      const orderedAt = new Date();

      const result = await materializeOrdersAndAttribution(client, {
        workspaceId: fixture.workspaceId,
        connectionId: fixture.connectionId,
        platformCode: fixture.platformCode,
        orders: {
          count: 1,
          orders: [
            {
              externalOrderId: `order-click-${randomUUID()}`,
              productExternalId: fixture.productExternalId,
              campaignExternalId: fixture.campaignExternalId,
              materialExternalId: fixture.materialExternalId,
              amountMinor: 12_345,
              status: 'paid',
              currency: 'CNY',
              orderedAt: orderedAt.toISOString(),
              clickedAt: new Date(orderedAt.getTime() - 2 * 86_400_000).toISOString(),
            },
          ],
        },
      });

      assert.deepEqual(
        {
          received: result.received,
          imported: result.imported,
          updated: result.updated,
          skipped: result.skipped,
          attributed: result.attributed,
          unAttributed: result.unAttributed,
          refunds: result.refunds,
        },
        { received: 1, imported: 1, updated: 0, skipped: 0, attributed: 1, unAttributed: 0, refunds: 0 },
      );

      const rows = await client.query<{
        attributionType: string;
        campaignId: string | null;
        videoMaterialId: string | null;
        amount: string;
        status: string;
      }>(
        `SELECT ar.attribution_type AS "attributionType",
                ar.campaign_id AS "campaignId",
                ar.video_material_id AS "videoMaterialId",
                o.amount::text AS amount,
                o.status
           FROM attribution_records ar
           JOIN orders o ON o.id = ar.order_id
          WHERE o.workspace_id=$1 AND o.platform=$2`,
        [fixture.workspaceId, fixture.platformCode],
      );
      assert.equal(rows.rowCount, 1);
      assert.equal(rows.rows[0]!.attributionType, 'click');
      assert.ok(rows.rows[0]!.campaignId);
      assert.ok(rows.rows[0]!.videoMaterialId);
      assert.equal(rows.rows[0]!.amount, '123.45');
      assert.equal(rows.rows[0]!.status, 'paid');
    });
  },
);

test(
  '曝光归因：点击缺失时 1 天窗口内按曝光归因',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withTransaction(async (client) => {
      const fixture = await createFixture(client);
      const orderedAt = new Date();

      const result = await materializeOrdersAndAttribution(client, {
        workspaceId: fixture.workspaceId,
        connectionId: fixture.connectionId,
        platformCode: fixture.platformCode,
        orders: {
          count: 1,
          orders: [
            {
              externalOrderId: `order-view-${randomUUID()}`,
              productExternalId: fixture.productExternalId,
              campaignExternalId: fixture.campaignExternalId,
              materialExternalId: fixture.materialExternalId,
              amountMinor: 9_900,
              status: 'paid',
              orderedAt: orderedAt.toISOString(),
              viewedAt: new Date(orderedAt.getTime() - 12 * 3_600_000).toISOString(),
            },
          ],
        },
      });

      assert.equal(result.attributed, 1);
      assert.equal(result.unAttributed, 0);
      const rows = await client.query<{ attributionType: string; campaignId: string | null }>(
        `SELECT ar.attribution_type AS "attributionType", ar.campaign_id AS "campaignId"
           FROM attribution_records ar
           JOIN orders o ON o.id = ar.order_id
          WHERE o.workspace_id=$1 AND o.platform=$2`,
        [fixture.workspaceId, fixture.platformCode],
      );
      assert.equal(rows.rows[0]!.attributionType, 'view');
      assert.ok(rows.rows[0]!.campaignId);
    });
  },
);

test(
  '超窗归因：未知归因不猜测计划与素材并记录原因',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withTransaction(async (client) => {
      const fixture = await createFixture(client);
      const orderedAt = new Date();

      const result = await materializeOrdersAndAttribution(client, {
        workspaceId: fixture.workspaceId,
        connectionId: fixture.connectionId,
        platformCode: fixture.platformCode,
        orders: {
          count: 1,
          orders: [
            {
              externalOrderId: `order-unknown-${randomUUID()}`,
              productExternalId: fixture.productExternalId,
              campaignExternalId: fixture.campaignExternalId,
              materialExternalId: fixture.materialExternalId,
              amountMinor: 6_600,
              status: 'paid',
              orderedAt: orderedAt.toISOString(),
              clickedAt: new Date(orderedAt.getTime() - 8 * 86_400_000).toISOString(),
              viewedAt: new Date(orderedAt.getTime() - 2 * 86_400_000).toISOString(),
            },
          ],
        },
      });

      assert.equal(result.attributed, 0);
      assert.equal(result.unAttributed, 1);
      const rows = await client.query<{
        attributionType: string;
        campaignId: string | null;
        videoMaterialId: string | null;
        metadata: Record<string, unknown>;
      }>(
        `SELECT ar.attribution_type AS "attributionType",
                ar.campaign_id AS "campaignId",
                ar.video_material_id AS "videoMaterialId",
                ar.metadata
           FROM attribution_records ar
           JOIN orders o ON o.id = ar.order_id
          WHERE o.workspace_id=$1 AND o.platform=$2`,
        [fixture.workspaceId, fixture.platformCode],
      );
      assert.equal(rows.rows[0]!.attributionType, 'unknown');
      assert.equal(rows.rows[0]!.campaignId, null);
      assert.equal(rows.rows[0]!.videoMaterialId, null);
      assert.match(String(rows.rows[0]!.metadata.reason), /outside_window/);
    });
  },
);

test(
  '部分退款幂等：退款金额变化才计一次退款',
  { skip: !process.env.DATABASE_URL },
  async () => {
    await withTransaction(async (client) => {
      const fixture = await createFixture(client);
      const orderedAt = new Date();
      const externalOrderId = `order-refund-${randomUUID()}`;
      const baseOrder = {
        externalOrderId,
        productExternalId: fixture.productExternalId,
        campaignExternalId: fixture.campaignExternalId,
        materialExternalId: fixture.materialExternalId,
        amountMinor: 20_000,
        refundAmountMinor: 3_000,
        status: 'partial_refund' as const,
        orderedAt: orderedAt.toISOString(),
        clickedAt: isoDaysAgo(1),
      };

      const first = await materializeOrdersAndAttribution(client, {
        workspaceId: fixture.workspaceId,
        connectionId: fixture.connectionId,
        platformCode: fixture.platformCode,
        orders: { count: 1, orders: [baseOrder] },
      });
      assert.equal(first.imported, 1);
      assert.equal(first.refunds, 1);

      const second = await materializeOrdersAndAttribution(client, {
        workspaceId: fixture.workspaceId,
        connectionId: fixture.connectionId,
        platformCode: fixture.platformCode,
        orders: { count: 1, orders: [baseOrder] },
      });
      assert.equal(second.imported, 0);
      assert.equal(second.updated, 1);
      assert.equal(second.refunds, 0);

      const rows = await client.query<{ refundAmount: string; status: string }>(
        `SELECT refund_amount::text AS "refundAmount", status FROM orders WHERE workspace_id=$1 AND platform=$2 AND external_order_id=$3`,
        [fixture.workspaceId, fixture.platformCode, externalOrderId],
      );
      assert.equal(rows.rowCount, 1);
      assert.equal(rows.rows[0]!.refundAmount, '30.00');
      assert.equal(rows.rows[0]!.status, 'partial_refund');
    });
  },
);

test('归因窗口纯函数：窗口边界与未知原因稳定', () => {
  const orderedAt = new Date('2026-09-20T12:00:00.000Z');

  const click = resolveAttributionWindow({
    orderedAt,
    clickedAt: new Date(orderedAt.getTime() - 7 * 86_400_000),
    clickWindowDays: 7,
    viewWindowDays: 1,
  });
  assert.equal(click.attributionType, 'click');

  const view = resolveAttributionWindow({
    orderedAt,
    viewedAt: new Date(orderedAt.getTime() - 1 * 86_400_000),
    clickWindowDays: 7,
    viewWindowDays: 1,
  });
  assert.equal(view.attributionType, 'view');

  const outside = resolveAttributionWindow({
    orderedAt,
    clickedAt: new Date(orderedAt.getTime() - 7 * 86_400_000 - 1),
    clickWindowDays: 7,
    viewWindowDays: 1,
  });
  assert.equal(outside.attributionType, 'unknown');
  assert.match(String(outside.metadata.reason), /outside_window/);

  const missing = resolveAttributionWindow({ orderedAt });
  assert.equal(missing.attributionType, 'unknown');
  assert.match(String(missing.metadata.reason), /missing/);
});
