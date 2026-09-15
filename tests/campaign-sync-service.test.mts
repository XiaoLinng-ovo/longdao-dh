import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';

import {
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

test('resolveCampaignPlatform falls back when the code is missing', () => {
  assert.equal(resolveCampaignPlatform(null), 'douyin');
  assert.equal(resolveCampaignPlatform(undefined), 'douyin');
  assert.equal(resolveCampaignPlatform(''), 'douyin');
});

test('resolveCampaignPlatform falls back for an unknown code and honours a custom fallback', () => {
  assert.equal(resolveCampaignPlatform('unknown-platform'), 'douyin');
  assert.equal(resolveCampaignPlatform('unknown-platform', 'kuaishou'), 'kuaishou');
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
