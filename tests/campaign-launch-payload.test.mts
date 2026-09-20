import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCampaignLaunchPayload,
  type CampaignPlatformRow,
} from '../apps/server/src/modules/campaigns.ts';

function row(overrides: Partial<CampaignPlatformRow> = {}): CampaignPlatformRow {
  return {
    id: 'campaign-1',
    workspaceId: 'workspace-1',
    status: 'approved',
    platformCode: 'douyin',
    adAccountId: 'account-1',
    advertiserId: 'advertiser-1',
    metadata: {},
    name: '秋季爆品投放',
    dailyBudget: '500.00',
    totalBudget: '5000.00',
    targetRoi: '3.00',
    startAt: '2026-09-21T00:00:00.000Z',
    endAt: '2026-09-30T00:00:00.000Z',
    productId: 'product-1',
    videoId: 'video-1',
    videoExternalId: 'platform-video-1',
    materialUrl: 'https://cdn.example.com/video.mp4',
    asset: { id: 'asset-1', bucket: 'materials', objectKey: 'videos/video.mp4' },
    ...overrides,
  };
}

test('buildCampaignLaunchPayload preserves budget, bid, ROI, material, targeting and schedule', () => {
  const payload = buildCampaignLaunchPayload(row({
    metadata: {
      bid: 2.5,
      targeting: { gender: 'female', age: ['25-34'] },
      rules: { stopLoss: true, autoScale: true },
    },
  }));

  assert.deepEqual(payload, {
    name: '秋季爆品投放',
    campaignName: '秋季爆品投放',
    advertiserId: 'advertiser-1',
    dailyBudget: 500,
    totalBudget: 5000,
    bid: 2.5,
    targetRoi: 3,
    videoId: 'video-1',
    videoExternalId: 'platform-video-1',
    materialUrl: 'https://cdn.example.com/video.mp4',
    asset: { id: 'asset-1', bucket: 'materials', objectKey: 'videos/video.mp4' },
    targeting: { gender: 'female', age: ['25-34'] },
    startAt: '2026-09-21T00:00:00.000Z',
    endAt: '2026-09-30T00:00:00.000Z',
    rules: { stopLoss: true, autoScale: true },
  });
});

test('buildCampaignLaunchPayload omits missing optional fields instead of fabricating platform values', () => {
  const payload = buildCampaignLaunchPayload(row({
    advertiserId: null,
    metadata: {},
    totalBudget: null,
    targetRoi: null,
    videoId: null,
    videoExternalId: null,
    materialUrl: null,
    asset: null,
    startAt: null,
    endAt: null,
  }));

  assert.deepEqual(payload, {
    name: '秋季爆品投放',
    campaignName: '秋季爆品投放',
    dailyBudget: 500,
  });
  for (const field of ['advertiserId', 'totalBudget', 'bid', 'targetRoi', 'videoId', 'videoExternalId', 'materialUrl', 'asset', 'targeting', 'startAt', 'endAt', 'rules']) {
    assert.equal(Object.hasOwn(payload, field), false, `${field} must be omitted`);
  }
});

test('buildCampaignLaunchPayload falls back to audience and targeting bid without dropping either semantic', () => {
  const payload = buildCampaignLaunchPayload(row({
    metadata: {
      audience: { region: ['上海'] },
      targeting: { bid: 3.6 },
    },
  }));

  assert.deepEqual(payload.targeting, { bid: 3.6 });
  assert.equal(payload.bid, 3.6);
});
