import type { PoolClient } from 'pg';

export function roundMoney(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function toMinorUnits(amount: number): number {
  return Math.round(roundMoney(amount) * 100);
}

export function fromMinorUnits(minor: number): number {
  if (!Number.isFinite(minor)) return 0;
  return roundMoney(minor / 100);
}

export function netAmount(amount: number, refund: number): number {
  return Math.max(0, roundMoney(amount - refund));
}

export function refundRate(refundAmount: number, grossGmv: number): number {
  if (grossGmv <= 0) return 0;
  return roundMoney((refundAmount / grossGmv) * 100, 2);
}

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
  const spend = toNumber(row.spend);
  const storedGmv = toNumber(row.storedGmv);
  const orders = toNumber(row.orders);
  const netGmv = toNumber(row.netGmv);
  const refundAmount = toNumber(row.refundAmount);
  const grossGmv = roundMoney(netGmv + refundAmount);
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    spend: roundMoney(spend),
    storedGmv: roundMoney(storedGmv),
    orders,
    netGmv: roundMoney(netGmv),
    grossGmv,
    refundAmount: roundMoney(refundAmount),
    refundRate: refundRate(refundAmount, grossGmv),
    roi: spend > 0 ? roundMoney(netGmv / spend, 3) : 0,
    updatedAt: row.updatedAt,
  };
}

export function summarizeCampaignPerformance(items: CampaignPerformance[]) {
  const summary = items.reduce(
    (acc, item) => {
      acc.spend += item.spend;
      acc.netGmv += item.netGmv;
      acc.grossGmv += item.grossGmv;
      acc.refundAmount += item.refundAmount;
      acc.orders += item.orders;
      acc.storedGmv += item.storedGmv;
      return acc;
    },
    { spend: 0, storedGmv: 0, netGmv: 0, grossGmv: 0, refundAmount: 0, orders: 0 },
  );
  return {
    ...summary,
    spend: roundMoney(summary.spend),
    storedGmv: roundMoney(summary.storedGmv),
    netGmv: roundMoney(summary.netGmv),
    grossGmv: roundMoney(summary.grossGmv),
    refundAmount: roundMoney(summary.refundAmount),
    refundRate: refundRate(summary.refundAmount, summary.grossGmv),
    roi: summary.spend > 0 ? roundMoney(summary.netGmv / summary.spend, 3) : 0,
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
  if (status === 'refunded') return roundMoney(currentAmount);
  if (bodyRefundAmount === undefined) return 0;
  const refund = roundMoney(bodyRefundAmount);
  if (refund <= 0) throw new Error('REFUND_AMOUNT_REQUIRED');
  return refund;
}

export function validateRefundAmount(refund: number, currentAmount: number) {
  if (refund <= 0) return 'REFUND_AMOUNT_REQUIRED';
  if (refund > currentAmount) return 'REFUND_AMOUNT_EXCEEDS_ORDER';
  return null;
}
