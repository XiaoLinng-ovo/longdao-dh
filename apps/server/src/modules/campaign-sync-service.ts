import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import {
  executeCampaignBudgetAdjustmentCommand,
  executePlatformCampaignCommand,
} from './campaigns.js';
import {
  addMinorUnits,
  divideMinorUnits,
  minorUnitsToMajorNumber,
  multiplyMinorUnits,
  tryMajorUnitsToMinor,
} from './money.js';
import { getBusinessRuleDefaults } from './settings/service.js';

export const campaignSyncFields = `id, workspace_id AS "workspaceId", campaign_id AS "campaignId",
  period_start AS "periodStart", period_end AS "periodEnd", metrics, source, status,
  captured_at AS "capturedAt"`;

export const campaignMetricFields = `id, workspace_id AS "workspaceId", campaign_id AS "campaignId",
  period_start AS "periodStart", period_end AS "periodEnd", metrics, source, status,
  captured_at AS "capturedAt"`;

export type CampaignSyncRow = {
  id: string;
  workspaceId: string;
  campaignId: string;
  periodStart: string;
  periodEnd: string;
  metrics: Record<string, unknown>;
  source: string;
  status: 'realtime' | 'delayed' | 'estimated' | 'final';
  capturedAt: string;
};

export type CampaignRuleDecision = {
  evaluatedAt: string;
  spend: number;
  gmv: number;
  roi: number;
  targetRoi: number;
  stopLossTriggered: boolean;
  autoScaleTriggered: boolean;
  nextStatus: string | null;
  allowedBudgetIncreasePercent: number;
  appliedAction: 'auto_pause' | 'auto_scale' | null;
  previousBudget: number;
  nextBudget: number | null;
  externalActionStatus: string | null;
  executionError: string | null;
};

export type CampaignRuleInput = {
  status: string;
  targetRoi: string | number | null;
  budget: string | number;
  metadata: unknown;
  metrics: Record<string, unknown>;
  defaults?: {
    stopLossSpend?: number;
    stopLossRoi?: number;
    autoScaleMultiplier?: number;
    maxBudgetIncreasePercent?: number;
  };
};

/**
 * Keep the code supplied by the caller. A missing code is a real data problem;
 * it must not silently turn an unsupported platform into Douyin.
 */
export function resolveCampaignPlatform(platformCode: string | null | undefined, fallback?: string) {
  const code = platformCode?.trim();
  if (code) return code;
  if (fallback !== undefined) return fallback.trim();
  throw new HttpError(409, 'PLATFORM_NOT_CONFIGURED', 'campaign has no platform code');
}

export async function upsertCampaignMetrics(client: PoolClient, workspaceId: string, campaignId: string, periodStart: string, periodEnd: string, metrics: Record<string, unknown>, source: string, status: string) {
  const result = await client.query<CampaignSyncRow>(
    `INSERT INTO campaign_metrics(workspace_id,campaign_id,period_start,period_end,metrics,source,status)
     VALUES($1,$2,$3::date,$4::date,$5::jsonb,$6,$7)
     ON CONFLICT (campaign_id, period_start, period_end)
     DO UPDATE SET metrics=EXCLUDED.metrics, source=EXCLUDED.source, status=EXCLUDED.status, captured_at=now()
     RETURNING ${campaignMetricFields}`,
    [workspaceId, campaignId, periodStart, periodEnd, JSON.stringify(metrics), source, status],
  );
  return result.rows[0];
}

function finiteMetric(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

/**
 * Pure rule evaluation used by the sync worker and contract tests.
 * Returns null when the campaign is not active (rules only act on live plans).
 */
export function evaluateCampaignRules(input: CampaignRuleInput): CampaignRuleDecision | null {
  if (input.status !== 'active') return null;

  const metadata = asRecord(input.metadata);
  const rules = asRecord(metadata.rules);
  const spend = finiteMetric(input.metrics.spend);
  const gmv = finiteMetric(input.metrics.gmv);
  const roi = spend > 0 ? gmv / spend : 0;
  const targetRoi = finiteMetric(input.targetRoi) || 1;
  const budget = finiteMetric(input.budget);

  const stopLoss = rules.stopLoss === true;
  const autoScale = rules.autoScale === true;
  const stopThreshold = asRecord(rules.stopLossThreshold);
  const scaleThreshold = asRecord(rules.autoScaleThreshold);

  const stopSpend = finiteMetric(stopThreshold.spend) || input.defaults?.stopLossSpend || 300;
  const stopRoi = finiteMetric(stopThreshold.roi) || input.defaults?.stopLossRoi || 1;
  const scaleMultiplier = finiteMetric(scaleThreshold.roiMultiplier) || input.defaults?.autoScaleMultiplier || 1.2;
  const maxBudgetIncreasePercent = finiteMetric(scaleThreshold.maxBudgetIncreasePercent)
    || input.defaults?.maxBudgetIncreasePercent
    || 30;

  const stopLossTriggered = stopLoss && spend >= stopSpend && roi < stopRoi;
  const autoScaleTriggered = !stopLossTriggered && autoScale && roi >= targetRoi * scaleMultiplier;
  const nextBudget = autoScaleTriggered
    ? minorUnitsToMajorNumber(addMinorUnits(
        tryMajorUnitsToMinor(budget),
        divideMinorUnits(
          multiplyMinorUnits(tryMajorUnitsToMinor(budget), String(maxBudgetIncreasePercent)),
          '100',
        ),
      ))
    : null;

  return {
    evaluatedAt: new Date().toISOString(),
    spend,
    gmv,
    roi: Number(roi.toFixed(3)),
    targetRoi,
    stopLossTriggered,
    autoScaleTriggered,
    nextStatus: stopLossTriggered ? 'paused' : null,
    allowedBudgetIncreasePercent: autoScaleTriggered ? maxBudgetIncreasePercent : 0,
    appliedAction: null,
    previousBudget: budget,
    nextBudget,
    externalActionStatus: null,
    executionError: null,
  };
}

async function loadRuleContext(campaignId: string, workspaceId: string) {
  const result = await query<{
    id: string;
    status: string;
    targetRoi: string | number | null;
    budget: string | number;
    metadata: Record<string, unknown>;
    platformCode: string | null;
    advertiserId: string | null;
    externalCampaignId: string | null;
  }>(
    `SELECT c.id,
            c.status,
            c.target_roi AS "targetRoi",
            c.budget,
            c.metadata,
            c.platform_code AS "platformCode",
            aa.external_account_id AS "advertiserId",
            c.metadata #>> '{platform,externalCampaignId}' AS "externalCampaignId"
       FROM campaigns c
       LEFT JOIN ad_accounts aa
         ON aa.id=c.ad_account_id
        AND aa.workspace_id=c.workspace_id
      WHERE c.id=$1 AND c.workspace_id=$2`,
    [campaignId, workspaceId],
  );
  return result?.rows[0];
}

async function persistRuleDecision(input: {
  workspaceId: string;
  campaignId: string;
  fromStatus: string;
  decisions: CampaignRuleDecision;
  requestId?: string | null;
}) {
  const { decisions } = input;
  await withTransaction(async (client) => {
    const locked = await client.query<{ status: string; metadata: Record<string, unknown> | null }>(
      `SELECT status, metadata FROM campaigns WHERE id=$1 AND workspace_id=$2 FOR UPDATE`,
      [input.campaignId, input.workspaceId],
    );
    if (!locked.rowCount) return;
    const currentStatus = locked.rows[0].status;
    const metadata = asRecord(locked.rows[0].metadata);
    const sync = asRecord(metadata.sync);

    // 命令执行成功后，状态/预算/事件/审计已经由业务命令处理；这里只补写最终 decisions。
    await client.query(
      `UPDATE campaigns SET metadata=$3::jsonb, updated_at=now() WHERE id=$1 AND workspace_id=$2`,
      [
        input.campaignId,
        input.workspaceId,
        JSON.stringify({ ...metadata, sync: { ...sync, decisions } }),
      ],
    );

    if (decisions.appliedAction && !decisions.executionError) return;

    const auditAction = decisions.appliedAction === 'auto_pause'
      ? 'campaign.rule.auto_pause'
      : decisions.appliedAction === 'auto_scale'
        ? 'campaign.rule.auto_scale'
        : 'campaign.rule.evaluate';
    await client.query(
      `INSERT INTO audit_logs(workspace_id, actor_user_id, action, resource_type, resource_id, request_id, result, details)
       VALUES($1, NULL, $2, 'campaign', $3, $4, $5, $6::jsonb)`,
      [
        input.workspaceId,
        auditAction,
        input.campaignId,
        input.requestId ?? null,
        decisions.executionError ? 'failure' : 'success',
        JSON.stringify({ fromStatus: input.fromStatus, toStatus: decisions.nextStatus, decisions }),
      ],
    );
  });
}

/**
 * Evaluate rules, execute the platform action outside the database transaction,
 * then persist the decision plus a system audit event. A failed platform call
 * never flips local business status; it records executionError instead.
 */
function campaignPlatformStatus(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const root = value as Record<string, unknown>;
  const metadata = asRecord(root.metadata);
  const platform = asRecord(metadata.platform);
  const status = platform.status ?? root.status;
  return typeof status === 'string' && status.trim() ? status.trim() : null;
}

/**
 * 规则评估只负责生成决策；状态和预算变更必须走 campaigns.ts 的可复用业务命令。
 */
export async function evaluateAndApplyCampaignRules(input: {
  workspaceId: string;
  campaignId: string;
  platformCode: string;
  metrics: Record<string, unknown>;
  requestId?: string | null;
}): Promise<CampaignRuleDecision | null> {
  const context = await loadRuleContext(input.campaignId, input.workspaceId);
  if (!context) return null;
  const defaults = await getBusinessRuleDefaults(input.workspaceId);

  const decisions = evaluateCampaignRules({
    status: context.status,
    targetRoi: context.targetRoi,
    budget: context.budget,
    metadata: context.metadata,
    metrics: input.metrics,
    defaults: {
      stopLossSpend: defaults.stopLossSpend,
      stopLossRoi: defaults.stopLossRoi,
      autoScaleMultiplier: defaults.autoScaleMultiplier,
      maxBudgetIncreasePercent: defaults.maxBudgetIncreasePercent,
    },
  });
  if (!decisions) return null;

  if (decisions.stopLossTriggered) {
    decisions.appliedAction = 'auto_pause';
    try {
      const result = await executePlatformCampaignCommand({
        campaignId: input.campaignId,
        workspaceId: input.workspaceId,
        userId: null,
        actorType: 'system',
        requestId: input.requestId ?? null,
        command: 'pause',
        reason: 'stopLoss',
        eventAction: 'auto_paused',
        auditAction: 'campaign.rule.auto_pause',
        metadataDecision: decisions as unknown as Record<string, unknown>,
      });
      decisions.externalActionStatus = campaignPlatformStatus(result);
    } catch (error) {
      decisions.executionError = error instanceof Error ? error.message : String(error);
    }
  } else if (decisions.autoScaleTriggered && decisions.nextBudget !== null) {
    decisions.appliedAction = 'auto_scale';
    try {
      const result = await executeCampaignBudgetAdjustmentCommand({
        campaignId: input.campaignId,
        workspaceId: input.workspaceId,
        nextBudget: decisions.nextBudget,
        userId: null,
        actorType: 'system',
        requestId: input.requestId ?? null,
        reason: 'autoScale',
        auditAction: 'campaign.rule.auto_scale',
        metadataDecision: decisions as unknown as Record<string, unknown>,
      });
      decisions.externalActionStatus = campaignPlatformStatus(result);
    } catch (error) {
      decisions.executionError = error instanceof Error ? error.message : String(error);
    }
  }

  await persistRuleDecision({
    workspaceId: input.workspaceId,
    campaignId: input.campaignId,
    fromStatus: context.status,
    decisions,
    requestId: input.requestId,
  });

  return decisions;
}

export async function updateCampaignFromMetrics(client: PoolClient, workspaceId: string, campaignId: string, metrics: Record<string, unknown>) {
  const spend = finiteMetric(metrics.spend);
  const gmv = finiteMetric(metrics.gmv);
  const impressions = finiteMetric(metrics.impressions);
  const clicks = finiteMetric(metrics.clicks);
  const result = await client.query(
    `UPDATE campaigns
     SET spend=$3::numeric,
         gmv=$4::numeric,
         metadata=jsonb_set(
           COALESCE(metadata, '{}'::jsonb),
           '{sync}',
           jsonb_build_object(
             'impressions', $5::numeric,
             'clicks', $6::numeric,
             'spend', $3::numeric,
             'gmv', $4::numeric,
             'syncedAt', now()
           ),
           true
         ),
         updated_at=now()
     WHERE id=$1 AND workspace_id=$2
     RETURNING id`,
    [campaignId, workspaceId, spend, gmv, impressions, clicks],
  );
  return result.rowCount ?? 0;
}

export async function setCampaignSyncStatus(
  campaignId: string,
  workspaceId: string,
  status: 'syncing' | 'synced' | 'failed',
  error?: string,
) {
  const result = await query(
    `UPDATE campaigns
        SET sync_status=$3::text,
            metadata=CASE
              WHEN $4::text IS NULL THEN metadata
              ELSE jsonb_set(COALESCE(metadata, '{}'::jsonb), '{sync,error}', to_jsonb($4::text), true)
            END,
            updated_at=now()
      WHERE id=$1 AND workspace_id=$2
      RETURNING id`,
    [campaignId, workspaceId, status, error ?? null],
  );
  return result?.rowCount ?? 0;
}

export async function loadCampaignSyncContext(campaignId: string, workspaceId: string) {
  const result = await query<{
    id: string;
    platformCode: string | null;
    adAccountId: string | null;
    advertiserId: string | null;
    externalCampaignId: string | null;
    platformAuthorized: boolean;
  }>(
    `SELECT c.id,
            c.platform_code AS "platformCode",
            c.ad_account_id AS "adAccountId",
            aa.external_account_id AS "advertiserId",
            c.metadata #>> '{platform,externalCampaignId}' AS "externalCampaignId",
            EXISTS (
              SELECT 1
                FROM platform_connections pc
               WHERE pc.workspace_id=c.workspace_id
                 AND pc.platform_code=c.platform_code
                 AND pc.status='active'
                 AND pc.auth_state='authorized'
            ) AS "platformAuthorized"
       FROM campaigns c
       LEFT JOIN ad_accounts aa
         ON aa.id=c.ad_account_id
        AND aa.workspace_id=c.workspace_id
      WHERE c.id=$1 AND c.workspace_id=$2`,
    [campaignId, workspaceId],
  );
  const row = result?.rows[0];
  if (!row) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
  return row;
}

export function toPeriodRange(now = new Date()) {
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - 6);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { periodStart: fmt(start), periodEnd: fmt(now) };
}
