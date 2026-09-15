import type { Job } from 'bullmq';
import { isDatabaseConfigured, withTransaction } from '../infrastructure/postgres.js';
import { getPlatformAdapter } from '../infrastructure/platform-adapters/index.js';
import {
  resolveCampaignPlatform,
  upsertCampaignMetrics,
  setCampaignSyncStatus,
  loadCampaignSyncContext,
  toPeriodRange,
} from '../modules/campaign-sync-service.js';

export type CampaignSyncPayload = {
  campaignId?: unknown;
  workspaceId?: unknown;
};

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export async function processCampaignSyncJob(job: Job<CampaignSyncPayload>) {
  const campaignId = nonEmptyString(job.data.campaignId) ? job.data.campaignId : undefined;
  const workspaceId = nonEmptyString(job.data.workspaceId) ? job.data.workspaceId : undefined;

  if (!campaignId || !workspaceId) {
    return {
      action: 'invalid_payload' as const,
      reason: 'campaignId and workspaceId are required',
    };
  }

  if (!isDatabaseConfigured()) {
    return { action: 'skipped' as const, campaignId, workspaceId, reason: 'database not configured' };
  }

  await setCampaignSyncStatus(campaignId, workspaceId, 'syncing');
  await job.updateProgress(10);

  try {
    const context = await loadCampaignSyncContext(campaignId, workspaceId);
    const platformCode = resolveCampaignPlatform(context.platformCode);
    const adapter = getPlatformAdapter(platformCode);
    const metricsResult = await adapter.syncMetrics();
    const range = toPeriodRange();

    await withTransaction(async (client) => {
      await upsertCampaignMetrics(
        client,
        workspaceId,
        campaignId,
        metricsResult.periodStart.slice(0, 10),
        metricsResult.periodEnd.slice(0, 10),
        metricsResult.metrics,
        platformCode,
        'realtime',
      );
    });

    await setCampaignSyncStatus(campaignId, workspaceId, 'synced');
    await job.updateProgress(100);
    await job.log(`campaign ${campaignId} synced via ${platformCode}`);
    return { action: 'succeeded' as const, campaignId, workspaceId, platformCode, range };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await setCampaignSyncStatus(campaignId, workspaceId, 'failed');
    await job.log(`campaign ${campaignId} sync failed: ${message}`);
    return { action: 'failed' as const, campaignId, workspaceId, reason: message };
  }
}
