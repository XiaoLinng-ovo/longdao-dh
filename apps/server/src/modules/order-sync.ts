import type { PoolClient } from 'pg';
import type { PlatformOrderStatus, SyncOrdersResult } from '../infrastructure/platform-adapters/types.js';
import { formatMinorUnits, tryMajorUnitsToMinor, tryParseMinorUnits, type MoneyMinor } from './money.js';

/**
 * 平台订单落库与自动归因。
 * 设计口径：点击归因 7 天、曝光归因 1 天；优先 click，其次 view，
 * 都不满足写 attribution_type=unknown 并记录 metadata.reason，绝不猜测归因对象。
 * 必须在调用方事务内执行，保证订单、归因与上游游标原子提交。
 */

export type OrderSyncInput = {
  workspaceId: string;
  connectionId: string;
  platformCode: string;
  orders: SyncOrdersResult;
};

export type OrderSyncResult = {
  received: number;
  imported: number;
  updated: number;
  skipped: number;
  attributed: number;
  unAttributed: number;
  refunds: number;
};

export type AttributionWindowInput = {
  orderedAt?: string | Date | null;
  clickedAt?: string | Date | null;
  viewedAt?: string | Date | null;
  clickWindowDays?: number | null;
  viewWindowDays?: number | null;
};

export type AttributionWindowResult = {
  attributionType: 'click' | 'view' | 'unknown';
  metadata: Record<string, unknown>;
};

const DAY_MS = 86_400_000;
const DEFAULT_CLICK_WINDOW_DAYS = 7;
const DEFAULT_VIEW_WINDOW_DAYS = 1;
const ORDER_STATUSES: readonly PlatformOrderStatus[] = ['pending', 'paid', 'refunded', 'partial_refund', 'cancelled'];

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function parseDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function windowDays(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

function minorUnits(value: unknown): MoneyMinor {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0n;
  return tryParseMinorUnits(Math.round(parsed), 0n, { allowNegative: true });
}

function minorToMajor(minor: MoneyMinor): string {
  return formatMinorUnits(minor);
}

function normalizeStatus(value: unknown): PlatformOrderStatus {
  const status = text(value);
  if (status && (ORDER_STATUSES as readonly string[]).includes(status)) return status as PlatformOrderStatus;
  throw new Error(`PLATFORM_ORDER_STATUS_INVALID: ${String(value)}`);
}

function computeRefundMinor(amountMinor: MoneyMinor, refundAmountMinor: unknown, status: PlatformOrderStatus): MoneyMinor {
  const parsed = typeof refundAmountMinor === 'number' ? refundAmountMinor : Number(refundAmountMinor);
  if (Number.isFinite(parsed)) {
    const refundMinor = tryParseMinorUnits(Math.round(parsed), 0n, { allowNegative: true });
    return refundMinor > 0n ? refundMinor : 0n;
  }
  if (status === 'refunded') return amountMinor;
  return 0n;
}

function isWithinWindow(orderedAt: Date, signalAt: Date | null, days: number): boolean {
  if (!signalAt) return false;
  const diff = orderedAt.getTime() - signalAt.getTime();
  if (diff < 0) return false;
  return diff <= days * DAY_MS;
}

export function resolveAttributionWindow(input: AttributionWindowInput = {}): AttributionWindowResult {
  const clickWindowDays = windowDays(input.clickWindowDays, DEFAULT_CLICK_WINDOW_DAYS);
  const viewWindowDays = windowDays(input.viewWindowDays, DEFAULT_VIEW_WINDOW_DAYS);
  const orderedAt = parseDate(input.orderedAt);
  const clickedAt = parseDate(input.clickedAt);
  const viewedAt = parseDate(input.viewedAt);

  if (!orderedAt) {
    return { attributionType: 'unknown', metadata: { reason: 'ordered_at_missing', clickWindowDays, viewWindowDays } };
  }
  if (isWithinWindow(orderedAt, clickedAt, clickWindowDays)) {
    return { attributionType: 'click', metadata: { clickWindowDays, viewWindowDays, signalAt: clickedAt!.toISOString() } };
  }
  if (isWithinWindow(orderedAt, viewedAt, viewWindowDays)) {
    return { attributionType: 'view', metadata: { clickWindowDays, viewWindowDays, signalAt: viewedAt!.toISOString() } };
  }

  const reasons: string[] = [];
  if (!clickedAt) reasons.push('click_missing');
  else if (clickedAt.getTime() > orderedAt.getTime()) reasons.push('click_after_order');
  else reasons.push('click_outside_window');
  if (!viewedAt) reasons.push('view_missing');
  else if (viewedAt.getTime() > orderedAt.getTime()) reasons.push('view_after_order');
  else reasons.push('view_outside_window');

  return { attributionType: 'unknown', metadata: { reason: reasons.join('; '), clickWindowDays, viewWindowDays } };
}

async function loadAttributionWindows(client: PoolClient, workspaceId: string) {
  const result = await client.query<{ clickWindowDays: number; viewWindowDays: number }>(
    `SELECT attribution_click_window_days AS "clickWindowDays",
            attribution_view_window_days AS "viewWindowDays"
       FROM workspaces WHERE id=$1`,
    [workspaceId],
  );
  return {
    clickWindowDays: windowDays(result.rows[0]?.clickWindowDays, DEFAULT_CLICK_WINDOW_DAYS),
    viewWindowDays: windowDays(result.rows[0]?.viewWindowDays, DEFAULT_VIEW_WINDOW_DAYS),
  };
}

async function resolveProductId(client: PoolClient, workspaceId: string, platformCode: string, externalId: unknown) {
  const id = text(externalId);
  if (!id) return null;
  const result = await client.query<{ id: string }>(
    `SELECT id FROM products WHERE workspace_id=$1 AND external_platform=$2 AND external_id=$3 LIMIT 1`,
    [workspaceId, platformCode, id],
  );
  return result.rows[0]?.id ?? null;
}

async function resolveCampaignId(client: PoolClient, workspaceId: string, platformCode: string, externalId: unknown) {
  const id = text(externalId);
  if (!id) return null;
  const result = await client.query<{ id: string }>(
    `SELECT id FROM campaigns
      WHERE workspace_id=$1 AND platform_code=$2 AND metadata #>> '{platform,externalCampaignId}' = $3 LIMIT 1`,
    [workspaceId, platformCode, id],
  );
  return result.rows[0]?.id ?? null;
}

async function resolveMaterialId(client: PoolClient, workspaceId: string, platformCode: string, externalId: unknown) {
  const id = text(externalId);
  if (!id) return null;
  const result = await client.query<{ id: string }>(
    `SELECT id FROM video_materials
      WHERE workspace_id=$1 AND source_platform=$2 AND metadata->>'externalId'=$3 LIMIT 1`,
    [workspaceId, platformCode, id],
  );
  return result.rows[0]?.id ?? null;
}

export async function materializeOrdersAndAttribution(
  client: PoolClient,
  input: OrderSyncInput,
): Promise<OrderSyncResult> {
  const result: OrderSyncResult = {
    received: input.orders.orders.length,
    imported: 0,
    updated: 0,
    skipped: 0,
    attributed: 0,
    unAttributed: 0,
    refunds: 0,
  };

  const windows = await loadAttributionWindows(client, input.workspaceId);

  for (const order of input.orders.orders) {
    const externalOrderId = text(order.externalOrderId);
    if (!externalOrderId) {
      result.skipped += 1;
      continue;
    }

    const parsedAmountMinor = minorUnits(order.amountMinor);
    const amountMinor = parsedAmountMinor > 0n ? parsedAmountMinor : 0n;
    const status = normalizeStatus(order.status);
    const refundMinor = computeRefundMinor(amountMinor, order.refundAmountMinor, status);
    const currency = text(order.currency) ?? 'CNY';
    const orderedAt = parseDate(order.orderedAt);

    const productId = await resolveProductId(client, input.workspaceId, input.platformCode, order.productExternalId);
    const campaignId = await resolveCampaignId(client, input.workspaceId, input.platformCode, order.campaignExternalId);
    const materialId = await resolveMaterialId(client, input.workspaceId, input.platformCode, order.materialExternalId);

    const existing = await client.query<{ refundAmount: string }>(
      `SELECT refund_amount::text AS "refundAmount" FROM orders
        WHERE workspace_id=$1 AND platform=$2 AND external_order_id=$3`,
      [input.workspaceId, input.platformCode, externalOrderId],
    );
    const previousRefundMinor = existing.rows[0] ? tryMajorUnitsToMinor(existing.rows[0].refundAmount, 0n) : 0n;

    const upserted = await client.query<{ id: string; inserted: boolean }>(
      `INSERT INTO orders
         (workspace_id, platform, external_order_id, product_id, campaign_id, amount, currency, status, refund_amount, ordered_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (workspace_id, platform, external_order_id)
       DO UPDATE SET
         amount=EXCLUDED.amount, currency=EXCLUDED.currency, status=EXCLUDED.status,
         refund_amount=EXCLUDED.refund_amount, ordered_at=EXCLUDED.ordered_at,
         product_id=EXCLUDED.product_id, campaign_id=EXCLUDED.campaign_id, updated_at=now()
       RETURNING id, (xmax = 0) AS inserted`,
      [
        input.workspaceId,
        input.platformCode,
        externalOrderId,
        productId,
        campaignId,
        minorToMajor(amountMinor),
        currency,
        status,
        minorToMajor(refundMinor),
        orderedAt,
      ],
    );
    const row = upserted.rows[0];
    if (row.inserted) result.imported += 1;
    else result.updated += 1;

    if ((status === 'refunded' || status === 'partial_refund') && refundMinor !== previousRefundMinor) {
      result.refunds += 1;
    }

    const decision = resolveAttributionWindow({
      orderedAt,
      clickedAt: order.clickedAt,
      viewedAt: order.viewedAt,
      clickWindowDays: windows.clickWindowDays,
      viewWindowDays: windows.viewWindowDays,
    });

    const attributedCampaignId = decision.attributionType === 'unknown' ? null : campaignId;
    const attributedMaterialId = decision.attributionType === 'unknown' ? null : materialId;

    await client.query(
      `INSERT INTO attribution_records
         (workspace_id, order_id, campaign_id, video_material_id, click_window_days, view_window_days,
          attribution_type, attributed_at, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now(), $8::jsonb)
       ON CONFLICT (order_id, attribution_type)
       DO UPDATE SET campaign_id=EXCLUDED.campaign_id, video_material_id=EXCLUDED.video_material_id,
         click_window_days=EXCLUDED.click_window_days, view_window_days=EXCLUDED.view_window_days,
         attributed_at=now(), metadata=EXCLUDED.metadata`,
      [
        input.workspaceId,
        row.id,
        attributedCampaignId,
        attributedMaterialId,
        windows.clickWindowDays,
        windows.viewWindowDays,
        decision.attributionType,
        JSON.stringify({ ...decision.metadata, platformCode: input.platformCode, connectionId: input.connectionId }),
      ],
    );

    if (decision.attributionType === 'unknown') result.unAttributed += 1;
    else result.attributed += 1;
  }

  return result;
}
