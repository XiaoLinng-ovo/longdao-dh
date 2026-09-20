import type { PoolClient } from 'pg';
import {
  addMinorUnits,
  formatMinorUnits,
  majorUnitsToMinor,
  minorUnitsToMajorNumber,
  netMinorUnits,
  ratioFromMinorUnits,
  refundRateFromMinorUnits,
  sumMinorUnits,
  toMinorUnitsExact,
  tryMajorUnitsToMinor,
  type MoneyMinor,
} from './money.js';

export {
  addMinorUnits,
  compareMinorUnits,
  divideMinorUnits,
  formatMinorUnits,
  fromMinorUnits,
  majorUnitsToMinor,
  minorUnitsToMajorNumber,
  minorUnitsToNumber,
  multiplyMinorUnits,
  netMinorUnits,
  netAmount,
  parseMinorUnits,
  percentageFromMinorUnits,
  ratioFromMinorUnits,
  refundRate,
  refundRateFromMinorUnits,
  roundMoney,
  subtractMinorUnits,
  sumMinorUnits,
  toMinorUnits,
  toMinorUnitsExact,
  tryMajorUnitsToMinor,
  tryParseMinorUnits,
  MoneyError,
  MINOR_UNIT_FACTOR,
  MINOR_UNIT_SCALE,
  type MoneyDecimal,
  type MoneyMinor,
  type ParseMoneyOptions,
} from './money.js';

export type CampaignPerformanceRow = {
  id: string;
  name: string;
  status: string;
  spend: string;
  storedGmv: string;
  orders: string;
  netGmv: string;
  refundAmount: string;
  updatedAt: string | null;
};

export type CampaignPerformance = {
  id: string;
  name: string;
  status: string;
  spend: number;
  storedGmv: number;
  orders: number;
  netGmv: number;
  grossGmv: number;
  refundAmount: number;
  refundRate: number;
  roi: number;
  updatedAt: string | null;
};

export function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function buildCampaignPerformance(row: CampaignPerformanceRow): CampaignPerformance {
  const spendMinor = tryMajorUnitsToMinor(row.spend, 0n);
  const storedGmvMinor = tryMajorUnitsToMinor(row.storedGmv, 0n);
  const orders = toNumber(row.orders);
  const netGmvMinor = tryMajorUnitsToMinor(row.netGmv, 0n);
  const refundAmountMinor = tryMajorUnitsToMinor(row.refundAmount, 0n);
  const grossGmvMinor = addMinorUnits(netGmvMinor, refundAmountMinor);
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    spend: minorUnitsToMajorNumber(spendMinor),
    storedGmv: minorUnitsToMajorNumber(storedGmvMinor),
    orders,
    netGmv: minorUnitsToMajorNumber(netGmvMinor),
    grossGmv: minorUnitsToMajorNumber(grossGmvMinor),
    refundAmount: minorUnitsToMajorNumber(refundAmountMinor),
    refundRate: refundRateFromMinorUnits(refundAmountMinor, grossGmvMinor),
    roi: ratioFromMinorUnits(netGmvMinor, spendMinor),
    updatedAt: row.updatedAt,
  };
}

export function summarizeCampaignPerformance(items: CampaignPerformance[]) {
  const spendMinor = sumMinorUnits(items.map((item) => majorUnitsToMinor(item.spend)));
  const storedGmvMinor = sumMinorUnits(items.map((item) => majorUnitsToMinor(item.storedGmv)));
  const netGmvMinor = sumMinorUnits(items.map((item) => majorUnitsToMinor(item.netGmv)));
  const grossGmvMinor = sumMinorUnits(items.map((item) => majorUnitsToMinor(item.grossGmv)));
  const refundAmountMinor = sumMinorUnits(items.map((item) => majorUnitsToMinor(item.refundAmount)));
  const orders = items.reduce((sum, item) => sum + item.orders, 0);
  return {
    spend: minorUnitsToMajorNumber(spendMinor),
    storedGmv: minorUnitsToMajorNumber(storedGmvMinor),
    netGmv: minorUnitsToMajorNumber(netGmvMinor),
    grossGmv: minorUnitsToMajorNumber(grossGmvMinor),
    refundAmount: minorUnitsToMajorNumber(refundAmountMinor),
    orders,
    refundRate: refundRateFromMinorUnits(refundAmountMinor, grossGmvMinor),
    roi: ratioFromMinorUnits(netGmvMinor, spendMinor),
  };
}

export async function loadOrderForRefund(
  client: PoolClient,
  workspaceId: string,
  orderId: string,
) {
  const result = await client.query<{
    id: string;
    amount: string;
    refundAmount: string;
    status: string;
  }>(
    `SELECT id, amount::text AS amount, refund_amount::text AS "refundAmount", status
       FROM orders
      WHERE workspace_id=$1 AND id=$2
      FOR UPDATE`,
    [workspaceId, orderId],
  );
  return result.rows[0] ?? null;
}

export function resolveRefundAmount(bodyRefundAmount: number | undefined, status: 'partial_refund' | 'refunded', currentAmount: number): number {
  if (status === 'refunded') return minorUnitsToMajorNumber(majorUnitsToMinor(currentAmount));
  if (bodyRefundAmount === undefined) return 0;
  const refundMinor = majorUnitsToMinor(bodyRefundAmount);
  if (refundMinor <= 0n) throw new Error('REFUND_AMOUNT_REQUIRED');
  return minorUnitsToMajorNumber(refundMinor);
}

export function validateRefundAmount(refund: number, currentAmount: number) {
  const refundMinor = majorUnitsToMinor(refund);
  const currentAmountMinor = majorUnitsToMinor(currentAmount);
  if (refundMinor <= 0n) return 'REFUND_AMOUNT_REQUIRED';
  if (refundMinor > currentAmountMinor) return 'REFUND_AMOUNT_EXCEEDS_ORDER';
  return null;
}

/** 退款金额的数据库边界格式：固定两位小数字符串。 */
export function refundAmountForStorage(value: number): string {
  return formatMinorUnits(majorUnitsToMinor(value));
}

export function netAmountFromValues(amount: string | number, refund: string | number): MoneyMinor {
  return netMinorUnits(toMinorUnitsExact(amount), toMinorUnitsExact(refund));
}
