import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';

import {
  evaluateCampaignRules,
  resolveCampaignPlatform,
  toPeriodRange,
} from '../apps/server/src/modules/campaign-sync-service.ts';
import { processCampaignSyncJob } from '../apps/server/src/workers/campaign-sync.ts';
import { processMaterialProcessingJob } from '../apps/server/src/workers/material-processing.ts';

function fakeJob<T>(data: T): Job<T> {
  return {
    data,
    updateProgress: async () => undefined,
    log: async () => undefined,
  } as unknown as Job<T>;
}

test('resolveCampaignPlatform keeps a supported platform code', () => {
  assert.equal(resolveCampaignPlatform('douyin'), 'douyin');
  assert.equal(resolveCampaignPlatform('kuaishou'), 'kuaishou');
  assert.equal(resolveCampaignPlatform('  douyin  '), 'douyin');
});

test('resolveCampaignPlatform fails closed when the code is missing', () => {
  for (const value of [null, undefined, '']) {
    assert.throws(
      () => resolveCampaignPlatform(value),
      (error: unknown) => (error as { code?: string }).code === 'PLATFORM_NOT_CONFIGURED',
    );
  }
  // A missing code may only be resolved by an explicit fallback.
  assert.equal(resolveCampaignPlatform(null, 'douyin'), 'douyin');
});

test('resolveCampaignPlatform keeps an unknown code visible and honours a custom fallback', () => {
  // An unknown code must never be silently rewritten to Douyin.
  assert.equal(resolveCampaignPlatform('unknown-platform'), 'unknown-platform');
  assert.equal(resolveCampaignPlatform('unknown-platform', 'kuaishou'), 'unknown-platform');
  assert.equal(resolveCampaignPlatform('', 'kuaishou'), 'kuaishou');
});

test('toPeriodRange returns a stable 7-day ISO date window ending today (UTC)', () => {
  const now = new Date('2026-09-15T12:00:00.000Z');
  const range = toPeriodRange(now);
  assert.equal(range.periodStart, '2026-09-09');
  assert.equal(range.periodEnd, '2026-09-15');
});

test('processCampaignSyncJob rejects a payload without campaignId and workspaceId', async () => {
  const result = await processCampaignSyncJob(fakeJob({}));
  assert.equal(result.action, 'invalid_payload');
  assert.equal(result.reason, 'campaignId and workspaceId are required');
});

test('processCampaignSyncJob skips without a configured database', async () => {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const result = await processCampaignSyncJob(fakeJob({ campaignId: 'c1', workspaceId: 'w1' }));
    assert.equal(result.action, 'skipped');
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});

test('processMaterialProcessingJob rejects a payload without workspaceId', async () => {
  const result = await processMaterialProcessingJob(fakeJob({}));
  assert.equal(result.action, 'invalid_payload');
  assert.equal(result.reason, 'workspaceId is required');
});

test('processMaterialProcessingJob skips without a configured database', async () => {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const result = await processMaterialProcessingJob(fakeJob({ workspaceId: 'w1', platformCode: 'douyin' }));
    assert.equal(result.action, 'skipped');
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});


test('evaluateCampaignRules returns null for a campaign that is not active', () => {
  const decision = evaluateCampaignRules({
    status: 'paused',
    targetRoi: 2,
    budget: 1000,
    metadata: { rules: { stopLoss: true, autoScale: true } },
    metrics: { spend: 500, gmv: 100 },
  });
  assert.equal(decision, null);
});

test('evaluateCampaignRules triggers stop-loss only after spend passes the threshold', () => {
  const enabled = {
    status: 'active',
    targetRoi: 2,
    budget: 1000,
    metadata: { rules: { stopLoss: true, stopLossThreshold: { spend: 300, roi: 1 } } },
  };
  const tooEarly = evaluateCampaignRules({ ...enabled, metrics: { spend: 299, gmv: 10 } });
  assert.equal(tooEarly?.stopLossTriggered, false);
  assert.equal(tooEarly?.appliedAction, null);

  const triggered = evaluateCampaignRules({ ...enabled, metrics: { spend: 500, gmv: 250 } });
  assert.equal(triggered?.stopLossTriggered, true);
  assert.equal(triggered?.nextStatus, 'paused');
  assert.equal(triggered?.nextBudget, null);
});

test('evaluateCampaignRules does not fire stop-loss when roi meets the floor', () => {
  const decision = evaluateCampaignRules({
    status: 'active',
    targetRoi: 2,
    budget: 1000,
    metadata: { rules: { stopLoss: true, stopLossThreshold: { spend: 300, roi: 1 } } },
    metrics: { spend: 500, gmv: 600 },
  });
  assert.equal(decision?.stopLossTriggered, false);
});

test('evaluateCampaignRules scales budget when roi beats target by the multiplier', () => {
  const decision = evaluateCampaignRules({
    status: 'active',
    targetRoi: 2,
    budget: 1000,
    metadata: {
      rules: { autoScale: true, autoScaleThreshold: { roiMultiplier: 1.2, maxBudgetIncreasePercent: 30 } },
    },
    metrics: { spend: 500, gmv: 1300 },
  });
  assert.equal(decision?.autoScaleTriggered, true);
  assert.equal(decision?.nextBudget, 1300);
  assert.equal(decision?.allowedBudgetIncreasePercent, 30);
  assert.equal(decision?.nextStatus, null);
});

test('evaluateCampaignRules gives stop-loss priority over auto-scale', () => {
  const decision = evaluateCampaignRules({
    status: 'active',
    targetRoi: 1,
    budget: 1000,
    metadata: {
      rules: {
        stopLoss: true,
        autoScale: true,
        stopLossThreshold: { spend: 100, roi: 2 },
        autoScaleThreshold: { roiMultiplier: 1.2, maxBudgetIncreasePercent: 50 },
      },
    },
    metrics: { spend: 500, gmv: 600 },
  });
  assert.equal(decision?.stopLossTriggered, true);
  assert.equal(decision?.autoScaleTriggered, false);
});

test('evaluateCampaignRules keeps rules disabled by default', () => {
  const decision = evaluateCampaignRules({
    status: 'active',
    targetRoi: 1,
    budget: 1000,
    metadata: {},
    metrics: { spend: 100000, gmv: 0 },
  });
  assert.equal(decision?.stopLossTriggered, false);
  assert.equal(decision?.autoScaleTriggered, false);
  assert.equal(decision?.appliedAction, null);
});
