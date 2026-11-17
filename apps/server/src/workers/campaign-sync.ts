import type { Job } from 'bullmq';
import { recordTaskFailure } from '../infrastructure/task-failure-logs.js';
import { isDatabaseConfigured, withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { getPlatformAdapterForWorkspace } from '../infrastructure/platform-adapters/index.js';
import {
  resolveCampaignPlatform,
  upsertCampaignMetrics,
  updateCampaignFromMetrics,
  evaluateAndApplyCampaignRules,
  setCampaignSyncStatus,
  loadCampaignSyncContext,
  toPeriodRange,
} from '../modules/campaign-sync-service.js';
import { resolveDouyinMarketingRuntimeConfig } from '../modules/settings/api-credentials.js';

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

  let platformCode: string | undefined;
  try {
    const context = await loadCampaignSyncContext(campaignId, workspaceId);
    const resolvedPlatformCode = resolveCampaignPlatform(context.platformCode);
    platformCode = resolvedPlatformCode;
    if (!context.platformAuthorized) {
      throw new HttpError(409, 'PLATFORM_NOT_AUTHORIZED', `No authorized ${resolvedPlatformCode} connection`);
    }
    if (!context.advertiserId) {
      throw new HttpError(409, 'AD_ACCOUNT_REQUIRED', 'campaign requires an ad account with an external account id');
    }
    if (!context.externalCampaignId) {
      throw new HttpError(409, 'PLATFORM_CAMPAIGN_NOT_LAUNCHED', 'campaign has not been launched on the platform');
    }

    const range = toPeriodRange();
    const adapter = await getPlatformAdapterForWorkspace(workspaceId, resolvedPlatformCode);
    const credentialConfig = resolvedPlatformCode === 'douyin'
      ? await resolveDouyinMarketingRuntimeConfig(workspaceId)
      : null;
    // External I/O intentionally happens before the metrics transaction.
    const metricsResult = await adapter.syncMetrics({
      advertiserId: context.advertiserId,
      campaignId,
      externalCampaignId: context.externalCampaignId,
      periodStart: range.periodStart,
      periodEnd: range.periodEnd,
      ...(credentialConfig?.enabled ? {
        credentials: {
          baseUrl: credentialConfig.baseUrl,
          appId: credentialConfig.appId,
          secret: credentialConfig.secret,
          accessToken: credentialConfig.accessToken,
          advertiserId: credentialConfig.advertiserId,
          redirectUri: credentialConfig.redirectUri,
        },
      } : {}),
    });

    await setCampaignSyncStatus(campaignId, workspaceId, 'syncing');
    await job.updateProgress(0);

    await withTransaction(async (client) => {
      await upsertCampaignMetrics(
        client,
        workspaceId,
        campaignId,
        metricsResult.periodStart.slice(0, 10),
        metricsResult.periodEnd.slice(0, 10),
        metricsResult.metrics,
        resolvedPlatformCode,
        'realtime',
      );

      await updateCampaignFromMetrics(client, workspaceId, campaignId, metricsResult.metrics);
    });

    // Rule actions call the external platform, so they must run outside the
    // metrics transaction. A platform failure is recorded in the decision
    // metadata without flipping the campaign business status.
    const ruleDecision = await evaluateAndApplyCampaignRules({
      workspaceId,
      campaignId,
      platformCode: resolvedPlatformCode,
      metrics: metricsResult.metrics,
    });
    if (ruleDecision?.executionError) {
      await recordTaskFailure({ source: 'campaign-rule', taskId: campaignId, workspaceId,
        error: ruleDecision.executionError, details: { stage: 'rule-execution', campaignId } });
      await job.log('campaign ' + campaignId + ' rule execution failed: ' + ruleDecision.executionError);
    }

    await setCampaignSyncStatus(campaignId, workspaceId, 'synced');
    await job.updateProgress(100);
    await job.log(`campaign ${campaignId} synced via ${resolvedPlatformCode}`);
    return { action: 'succeeded' as const, campaignId, workspaceId, platformCode: resolvedPlatformCode, range, ruleDecision };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await setCampaignSyncStatus(campaignId, workspaceId, 'failed', message);
    } catch {
      // Preserve the original adapter/configuration error if status logging itself fails.
    }
    await job.log(`campaign ${campaignId} sync failed: ${message}`);
    return {
      action: 'failed' as const,
      campaignId,
      workspaceId,
      ...(platformCode ? { platformCode } : {}),
      reason: message,
    };
  }
}



