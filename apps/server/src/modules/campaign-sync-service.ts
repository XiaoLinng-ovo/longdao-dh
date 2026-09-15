import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { getPlatformAdapter } from '../infrastructure/platform-adapters/index.js';
import { HttpError } from '../infrastructure/http.js';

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

export function resolveCampaignPlatform(platformCode: string | null | undefined, fallback = 'douyin') {
  const code = platformCode?.trim();
  if (!code) return fallback;
  try {
    getPlatformAdapter(code);
    return code;
  } catch {
    return fallback;
  }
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

export async function setCampaignSyncStatus(campaignId: string, workspaceId: string, status: 'syncing' | 'synced' | 'failed') {
  const result = await query(
    `UPDATE campaigns SET sync_status=$3, updated_at=now() WHERE id=$1 AND workspace_id=$2 RETURNING id`,
    [campaignId, workspaceId, status],
  );
  return result?.rowCount ?? 0;
}

export async function loadCampaignSyncContext(campaignId: string, workspaceId: string) {
  const result = await query<{ id: string; platformCode: string | null }>(
    `SELECT id, platform_code AS "platformCode" FROM campaigns WHERE id=$1 AND workspace_id=$2`,
    [campaignId, workspaceId],
  );
  if (!result?.rows[0]) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
  return result.rows[0];
}

export function toPeriodRange(now = new Date()) {
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - 6);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { periodStart: fmt(start), periodEnd: fmt(now) };
}
