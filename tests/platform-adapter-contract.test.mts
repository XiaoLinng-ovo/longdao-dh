import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mockPlatformAdapters } from '../apps/server/src/infrastructure/platform-adapters/mock-adapters.ts';
import { getPlatformAdapter } from '../apps/server/src/infrastructure/platform-adapters/index.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';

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

test('pauseCampaign() returns success with paused status', async () => {
  const result = await mockPlatformAdapters.douyin.pauseCampaign();
  assert.equal(result.success, true);
  assert.equal(result.status, 'paused');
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

test('getPlatformAdapter("douyin") returns the same instance as mockPlatformAdapters.douyin', () => {
  assert.equal(getPlatformAdapter('douyin'), mockPlatformAdapters.douyin);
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
