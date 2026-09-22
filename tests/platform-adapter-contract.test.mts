import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { mockPlatformAdapters } from '../apps/server/src/infrastructure/platform-adapters/mock-adapters.ts';
import { getPlatformAdapter, getPlatformAdapterForWorkspace } from '../apps/server/src/infrastructure/platform-adapters/index.ts';
import { DouyinMarketingAdapter } from '../apps/server/src/infrastructure/platform-adapters/douyin-marketing-adapter.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';

const DOUYIN_ENV_KEYS = [
  'PLATFORM_DOUYIN_MARKETING_BASE_URL',
  'PLATFORM_DOUYIN_MARKETING_APP_ID',
  'PLATFORM_DOUYIN_MARKETING_SECRET',
  'PLATFORM_DOUYIN_MARKETING_ACCESS_TOKEN',
  'PLATFORM_DOUYIN_MARKETING_ADVERTISER_ID',
] as const;

const TRACKED_ENV_KEYS = ['NODE_ENV', 'PLATFORM_ADAPTER_MODE', ...DOUYIN_ENV_KEYS] as const;
const originalEnv = Object.fromEntries(TRACKED_ENV_KEYS.map((key) => [key, process.env[key]])) as Record<string, string | undefined>;

function restoreOriginalEnv() {
  for (const key of TRACKED_ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function assertUnconfigured(error: unknown) {
  assert.ok(error instanceof HttpError);
  assert.equal(error.statusCode, 503);
  assert.equal(error.code, 'NOT_CONFIGURED');
  return true;
}

beforeEach(() => {
  restoreOriginalEnv();
  for (const key of DOUYIN_ENV_KEYS) delete process.env[key];
  process.env.PLATFORM_ADAPTER_MODE = 'mock';
});

afterEach(() => {
  restoreOriginalEnv();
});

test('mockPlatformAdapters exposes douyin and kuaishou adapters', () => {
  assert.ok(mockPlatformAdapters.douyin);
  assert.ok(mockPlatformAdapters.kuaishou);
});

test('authorize() returns an object with a non-empty http authorizationUrl', async () => {
  const result = await mockPlatformAdapters.douyin.authorize();
  assert.equal(typeof result, 'object');
  assert.ok(result !== null);
  assert.equal(typeof result.authorizationUrl, 'string');
  assert.ok(result.authorizationUrl.length > 0);
  assert.ok(result.authorizationUrl.startsWith('http'));
});

test('syncProducts() returns products and a matching count', async () => {
  const result = await mockPlatformAdapters.douyin.syncProducts();
  assert.ok(Array.isArray(result.products));
  assert.equal(typeof result.count, 'number');
  assert.equal(result.count, result.products.length);
  for (const product of result.products) {
    assert.ok('externalId' in product);
    assert.ok('platform' in product);
  }
});

test('syncMaterials() returns materials and a matching count', async () => {
  const result = await mockPlatformAdapters.douyin.syncMaterials();
  assert.ok(Array.isArray(result.materials));
  assert.equal(typeof result.count, 'number');
  assert.equal(result.count, result.materials.length);
  for (const material of result.materials) {
    assert.ok('externalId' in material);
    assert.ok('type' in material);
  }
});

test('syncOrders() returns stable, self-consistent orders for all refund states', async () => {
  const first = await mockPlatformAdapters.douyin.syncOrders();
  const second = await mockPlatformAdapters.douyin.syncOrders();

  assert.ok(Array.isArray(first.orders));
  assert.ok(first.orders.length >= 3);
  assert.equal(first.count, first.orders.length);
  assert.deepEqual(first.orders.map((order) => order.externalOrderId), second.orders.map((order) => order.externalOrderId));
  assert.deepEqual(new Set(first.orders.map((order) => order.status)), new Set(['paid', 'refunded', 'partial_refund']));

  for (const order of first.orders) {
    assert.equal(Number.isSafeInteger(order.amountMinor), true);
    assert.ok(order.amountMinor > 0);
    assert.equal(Number.isSafeInteger(order.refundAmountMinor ?? 0), true);
    assert.ok((order.refundAmountMinor ?? 0) >= 0);
    assert.ok((order.refundAmountMinor ?? 0) <= order.amountMinor);
    if (order.status === 'refunded') assert.equal(order.refundAmountMinor, order.amountMinor);
    if (order.status === 'partial_refund') {
      assert.ok((order.refundAmountMinor ?? 0) > 0);
      assert.ok((order.refundAmountMinor ?? 0) < order.amountMinor);
    }
  }
});

test('createCampaign() returns success with non-empty identifiers', async () => {
  const result = await mockPlatformAdapters.douyin.createCampaign();
  assert.equal(result.success, true);
  assert.equal(typeof result.campaignId, 'string');
  assert.ok(result.campaignId.length > 0);
  assert.equal(typeof result.externalId, 'string');
  assert.ok(result.externalId.length > 0);
  assert.equal(typeof result.status, 'string');
  assert.ok(result.status.length > 0);
});

test('createCampaign() echoes a real externalId so launch payloads can be verified', async () => {
  const result = await mockPlatformAdapters.douyin.createCampaign({ externalId: 'ext-launch-001' });
  assert.equal(result.success, true);
  assert.equal(result.externalId, 'ext-launch-001');
  assert.equal(result.campaignId, 'ext-launch-001');
});

test('pauseCampaign() returns success with paused status', async () => {
  const result = await mockPlatformAdapters.douyin.pauseCampaign();
  assert.equal(result.success, true);
  assert.equal(result.status, 'paused');
});

test('updateCampaignBudget() returns success and echoes the new budget', async () => {
  const result = await mockPlatformAdapters.douyin.updateCampaignBudget('douyin-campaign-1', 1250.5);
  assert.equal(result.success, true);
  assert.equal(result.externalId, 'douyin-campaign-1');
  assert.equal(result.status, 'budget_updated:1250.5');
});

test('unconfigured real adapter rejects updateCampaignBudget with NOT_CONFIGURED', async () => {
  delete process.env.PLATFORM_ADAPTER_MODE;
  const adapter = getPlatformAdapter('douyin');
  await assert.rejects(
    () => adapter.updateCampaignBudget('external-1', 500),
    assertUnconfigured,
  );
});

test('unconfigured real adapter rejects syncOrders with NOT_CONFIGURED', async () => {
  delete process.env.PLATFORM_ADAPTER_MODE;
  const adapter = getPlatformAdapter('douyin');
  await assert.rejects(
    () => adapter.syncOrders({ updatedSince: '2026-09-01T00:00:00.000Z', cursor: 'cursor-1' }),
    assertUnconfigured,
  );
});

test('real adapter syncOrders uses the HTTP order endpoint and maps list fields', async () => {
  const config = {
    PLATFORM_DOUYIN_MARKETING_BASE_URL: 'https://open.douyin.example',
    PLATFORM_DOUYIN_MARKETING_APP_ID: 'app-id',
    PLATFORM_DOUYIN_MARKETING_SECRET: 'secret',
    PLATFORM_DOUYIN_MARKETING_ACCESS_TOKEN: 'access-token',
    PLATFORM_DOUYIN_MARKETING_ADVERTISER_ID: 'advertiser-id',
  };
  let requestedUrl: URL | undefined;
  let requestedInit: RequestInit | undefined;
  const fetchImpl: typeof fetch = async (input, init) => {
    requestedUrl = new URL(String(input));
    requestedInit = init;
    return new Response(JSON.stringify({
      code: 0,
      data: {
        list: [
          {
            order_id: 'order-1001',
            product_id: 'product-1001',
            campaign_id: 'campaign-1001',
            material_id: 'material-1001',
            status: 'paid',
            pay_amount: '99.00',
            currency: 'CNY',
            order_time: 1788336000,
            click_time: 1788249600,
            view_time: 1788246000,
          },
          {
            order_id: 'order-1002',
            status: 'partial_refund',
            pay_amount_minor: 19900,
            refund_amount_minor: 5000,
          },
          {
            order_id: 'order-1003',
            status: 'refunded',
            amount: 50,
            refund_amount: 50,
          },
        ],
        cursor: 'next-cursor',
        has_more: true,
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const adapter = new DouyinMarketingAdapter(config, fetchImpl);
  const result = await adapter.syncOrders({
    updatedSince: '2026-09-01T00:00:00.000Z',
    cursor: 'current-cursor',
  });

  assert.ok(requestedUrl);
  assert.equal(requestedUrl?.pathname, '/open_api/v3.0/order/get/');
  assert.equal(requestedUrl?.searchParams.get('updated_since'), '2026-09-01T00:00:00.000Z');
  assert.equal(requestedUrl?.searchParams.get('cursor'), 'current-cursor');
  assert.equal(requestedUrl?.searchParams.get('advertiser_id'), 'advertiser-id');
  assert.equal(requestedInit?.method, 'GET');
  assert.equal(result.count, 3);
  assert.equal(result.count, result.orders.length);
  assert.equal(result.cursor, 'next-cursor');
  assert.equal(result.hasMore, true);

  const [paid, partialRefund, refunded] = result.orders;
  assert.equal(paid.externalOrderId, 'order-1001');
  assert.equal(paid.productExternalId, 'product-1001');
  assert.equal(paid.campaignExternalId, 'campaign-1001');
  assert.equal(paid.materialExternalId, 'material-1001');
  assert.equal(paid.amountMinor, 9900);
  assert.equal(paid.currency, 'CNY');
  assert.equal(paid.orderedAt, '2026-09-02T08:00:00.000Z');
  assert.equal(partialRefund.amountMinor, 19900);
  assert.equal(partialRefund.refundAmountMinor, 5000);
  assert.equal(refunded.amountMinor, 5000);
  assert.equal(refunded.refundAmountMinor, 5000);
});

test('real adapter syncOrders rejects unsupported or invalid platform data', async () => {
  const config = {
    PLATFORM_DOUYIN_MARKETING_BASE_URL: 'https://open.douyin.example',
    PLATFORM_DOUYIN_MARKETING_APP_ID: 'app-id',
    PLATFORM_DOUYIN_MARKETING_SECRET: 'secret',
    PLATFORM_DOUYIN_MARKETING_ACCESS_TOKEN: 'access-token',
    PLATFORM_DOUYIN_MARKETING_ADVERTISER_ID: 'advertiser-id',
  };

  const unsupportedStatus = new DouyinMarketingAdapter(config, async () => new Response(JSON.stringify({
    code: 0,
    data: { list: [{ order_id: 'order-1', status: 'unknown-state', amount: 10 }] },
  }), { status: 200 }));
  await assert.rejects(
    () => unsupportedStatus.syncOrders(),
    (error: unknown) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.statusCode, 502);
      assert.equal(error.code, 'PLATFORM_INVALID_RESPONSE');
      return true;
    },
  );

  const malformedList = new DouyinMarketingAdapter(config, async () => new Response(JSON.stringify({
    code: 0,
    data: { list: [] },
  }), { status: 200 }));
  const emptyResult = await malformedList.syncOrders();
  assert.equal(emptyResult.count, 0);
  assert.deepEqual(emptyResult.orders, []);
});

test('resumeCampaign() returns success with running status', async () => {
  const result = await mockPlatformAdapters.douyin.resumeCampaign();
  assert.equal(result.success, true);
  assert.equal(result.status, 'running');
});

test('getCampaignStatus() returns three non-empty string fields', async () => {
  const result = await mockPlatformAdapters.douyin.getCampaignStatus();
  assert.equal(typeof result.campaignId, 'string');
  assert.ok(result.campaignId.length > 0);
  assert.equal(typeof result.externalId, 'string');
  assert.ok(result.externalId.length > 0);
  assert.equal(typeof result.status, 'string');
  assert.ok(result.status.length > 0);
});

test('syncMetrics() returns an object metrics with non-empty period strings', async () => {
  const result = await mockPlatformAdapters.douyin.syncMetrics();
  assert.equal(typeof result.metrics, 'object');
  assert.ok(result.metrics !== null);
  assert.equal(typeof result.periodStart, 'string');
  assert.ok(result.periodStart.length > 0);
  assert.equal(typeof result.periodEnd, 'string');
  assert.ok(result.periodEnd.length > 0);
});

test('refreshAuthorization() resolves to "refreshed"', async () => {
  const result = await mockPlatformAdapters.douyin.refreshAuthorization();
  assert.equal(result, 'refreshed');
});

test('mock mode explicitly returns the mock douyin adapter', () => {
  process.env.PLATFORM_ADAPTER_MODE = 'mock';
  assert.equal(getPlatformAdapter('douyin'), mockPlatformAdapters.douyin);
});

test('default real mode returns the real adapter and fails closed when unconfigured', async () => {
  delete process.env.PLATFORM_ADAPTER_MODE;

  const adapter = getPlatformAdapter('douyin');
  assert.ok(adapter instanceof DouyinMarketingAdapter);
  assert.notEqual(adapter, mockPlatformAdapters.douyin);

  await assert.rejects(() => adapter.createCampaign(), assertUnconfigured);
  await assert.rejects(
    () => adapter.syncMetrics({
      externalCampaignId: 'external-campaign-id',
      periodStart: '2026-09-01',
      periodEnd: '2026-09-07',
    }),
    assertUnconfigured,
  );
});

test('workspace adapter lookup falls back to mock in development without credentials', async () => {
  process.env.PLATFORM_ADAPTER_MODE = 'real';
  process.env.NODE_ENV = 'development';
  const adapter = await getPlatformAdapterForWorkspace('00000000-0000-0000-0000-000000000001', 'douyin');
  assert.equal(adapter, mockPlatformAdapters.douyin);
});

test('getPlatformAdapter("unknown") throws HttpError with 400 and UNSUPPORTED_PLATFORM', () => {
  assert.throws(
    () => getPlatformAdapter('unknown'),
    (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, 'UNSUPPORTED_PLATFORM');
      return true;
    },
  );
});
