import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { closeDatabase, getPool } from '../apps/server/src/infrastructure/postgres.ts';
import { executeSavedMetricView, queryMetricDefinition, validateSavedMetricViewConfig } from '../apps/server/src/modules/metric-query.ts';

type Fixture = {
  organizationId: string;
  workspaceId: string;
  productId: string;
  campaignId: string;
  otherOrganizationId: string;
  otherWorkspaceId: string;
  otherProductId: string;
  otherCampaignId: string;
  client: Awaited<ReturnType<NonNullable<ReturnType<typeof getPool>>['connect']>>;
};

async function createFixture(): Promise<Fixture> {
  const pool = getPool();
  assert.ok(pool, 'DATABASE_URL is required');
  const client = await pool.connect();
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const productId = randomUUID();
  const campaignId = randomUUID();
  const otherOrganizationId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const otherProductId = randomUUID();
  const otherCampaignId = randomUUID();

  await client.query('BEGIN');
  await client.query(
    `INSERT INTO organizations(id, name) VALUES ($1,$2), ($3,$4)`,
    [organizationId, `metric-query-org-${randomUUID()}`, otherOrganizationId, `metric-query-org-${randomUUID()}`],
  );
  await client.query(
    `INSERT INTO workspaces(id, organization_id, name) VALUES ($1,$2,$3), ($4,$5,$6)`,
    [workspaceId, organizationId, `metric-query-ws-${randomUUID()}`, otherWorkspaceId, otherOrganizationId, `metric-query-ws-${randomUUID()}`],
  );
  await client.query(
    `INSERT INTO products(id, workspace_id, title) VALUES ($1,$2,$3), ($4,$5,$6)`,
    [productId, workspaceId, '指标测试商品', otherProductId, otherWorkspaceId, '隔离测试商品'],
  );
  await client.query(
    `INSERT INTO campaigns(id, workspace_id, product_id, name, status, spend, budget, total_budget, platform_code, created_at)
     VALUES ($1,$2,$3,$4,'active',50,200,200,'douyin',now()), ($5,$6,$7,$8,'active',999,1000,1000,'douyin',now())`,
    [campaignId, workspaceId, productId, `metric-query-campaign-${randomUUID()}`, otherCampaignId, otherWorkspaceId, otherProductId, `metric-query-campaign-${randomUUID()}`],
  );
  await client.query(
    `INSERT INTO orders(workspace_id, platform, external_order_id, product_id, campaign_id, amount, refund_amount, status, ordered_at)
     VALUES ($1,'douyin',$2,$3,$4,150,0,'paid',now()), ($5,'douyin',$6,$7,$8,999,0,'paid',now())`,
    [workspaceId, `metric-query-order-${randomUUID()}`, productId, campaignId, otherWorkspaceId, `metric-query-order-${randomUUID()}`, otherProductId, otherCampaignId],
  );

  return { organizationId, workspaceId, productId, campaignId, otherOrganizationId, otherWorkspaceId, otherProductId, otherCampaignId, client };
}

async function cleanupFixture(fixture: Fixture) {
  await fixture.client.query('ROLLBACK').catch(() => undefined);
  fixture.client.release();
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined;
}

after(async () => {
  await closeDatabase();
});

test('MetricDefinition -> MetricQuery 按真实订单与消耗计算 ROI', { skip: !process.env.DATABASE_URL }, async () => {
  const fixture = await createFixture();
  try {
    const result = await queryMetricDefinition('overall_roi', {
      workspaceId: fixture.workspaceId,
      campaignId: fixture.campaignId,
      groupBy: ['campaign_id'],
    }, fixture.client);

    assert.equal(result.metric.key, 'overall_roi');
    assert.equal(result.metric.aggregation, 'sum');
    assert.equal(result.metric.currency, 'CNY');
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].dimensions.campaign_id, fixture.campaignId);
    assert.equal(result.rows[0].value, 3);
    assert.equal(result.totalRow.value, 3);
  } finally {
    await cleanupFixture(fixture);
  }
});

test('未知指标返回 METRIC_NOT_FOUND', { skip: !process.env.DATABASE_URL }, async () => {
  const fixture = await createFixture();
  try {
    await assert.rejects(
      () => queryMetricDefinition('not_a_metric', { workspaceId: fixture.workspaceId }, fixture.client),
      (error) => errorCode(error) === 'METRIC_NOT_FOUND',
    );
  } finally {
    await cleanupFixture(fixture);
  }
});

test('注入式分组字段返回 METRIC_QUERY_INVALID', { skip: !process.env.DATABASE_URL }, async () => {
  const fixture = await createFixture();
  try {
    await assert.rejects(
      () => queryMetricDefinition('overall_roi', {
        workspaceId: fixture.workspaceId,
        groupBy: ['amount); DROP TABLE orders; --' as never],
      }, fixture.client),
      (error) => errorCode(error) === 'METRIC_QUERY_INVALID',
    );
  } finally {
    await cleanupFixture(fixture);
  }
});

test('分母为 0 时比率返回 0 且带出口径 warning', { skip: !process.env.DATABASE_URL }, async () => {
  const fixture = await createFixture();
  try {
    await fixture.client.query('UPDATE campaigns SET spend=0 WHERE id=$1', [fixture.campaignId]);
    const result = await queryMetricDefinition('overall_roi', { workspaceId: fixture.workspaceId, campaignId: fixture.campaignId }, fixture.client);
    assert.equal(result.totalRow.value, 0);
    assert.ok(result.warnings.some((warning) => warning.includes('分母为 0')));
  } finally {
    await cleanupFixture(fixture);
  }
});

test('workspace 隔离：不同 workspace 的订单和消耗不参与聚合', { skip: !process.env.DATABASE_URL }, async () => {
  const fixture = await createFixture();
  try {
    const result = await queryMetricDefinition('overall_roi', { workspaceId: fixture.workspaceId }, fixture.client);
    assert.equal(result.totalRow.value, 3);

    const otherResult = await queryMetricDefinition('overall_roi', { workspaceId: fixture.otherWorkspaceId }, fixture.client);
    assert.equal(otherResult.totalRow.value, 999 / 999);
  } finally {
    await cleanupFixture(fixture);
  }
});

test('保存视图配置可执行 MetricQuery 并返回 ChartView 所需结构', { skip: !process.env.DATABASE_URL }, async () => {
  const fixture = await createFixture();
  try {
    const result = await executeSavedMetricView({
      workspaceId: fixture.workspaceId,
      chartViewType: 'metric',
      config: {
        metric: 'budget_usage_rate',
        campaignId: fixture.campaignId,
        product: fixture.productId,
        groupBy: ['product_id'],
      },
      client: fixture.client,
    });

    assert.equal(result.metric.key, 'budget_usage_rate');
    assert.equal(result.metric.unit, 'percent');
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].dimensions.product_id, fixture.productId);
    assert.equal(result.rows[0].value, 25);
  } finally {
    await cleanupFixture(fixture);
  }
});

test('保存视图非法 limit 返回 METRIC_QUERY_INVALID', () => {
  assert.throws(
    () => validateSavedMetricViewConfig({ metric: 'overall_roi', limit: 'not-a-number' }),
    (error) => errorCode(error) === 'METRIC_QUERY_INVALID',
  );
});
