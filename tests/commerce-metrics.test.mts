import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  roundMoney,
  toMinorUnits,
  fromMinorUnits,
  netAmount,
  refundRate,
  resolveRefundAmount,
  validateRefundAmount,
  buildCampaignPerformance,
  summarizeCampaignPerformance,
} from '../apps/server/src/modules/commerce-metrics.ts';

test('roundMoney keeps two decimals and rejects non-finite values', () => {
  assert.equal(roundMoney(12.345), 12.35);
  assert.equal(roundMoney(12.344), 12.34);
  assert.equal(roundMoney(Number.NaN), 0);
  assert.equal(roundMoney(Number.POSITIVE_INFINITY), 0);
});

test('minor unit helpers avoid float precision loss', () => {
  assert.equal(toMinorUnits(12.34), 1234);
  assert.equal(toMinorUnits(0.1), 10);
  assert.equal(fromMinorUnits(1234), 12.34);
  assert.equal(fromMinorUnits(Number.NaN), 0);
});

test('netAmount clamps refunded orders at zero', () => {
  assert.equal(netAmount(1000, 250), 750);
  assert.equal(netAmount(100, 150), 0);
  assert.equal(netAmount(500, 0), 500);
});

test('refundRate is zero when no gross GMV exists', () => {
  assert.equal(refundRate(100, 0), 0);
  assert.equal(refundRate(25, 100), 25);
});

test('resolveRefundAmount uses the full order amount for refunded status', () => {
  assert.equal(resolveRefundAmount(undefined, 'refunded', 199.99), 199.99);
  assert.equal(resolveRefundAmount(10, 'partial_refund', 199.99), 10);
});

test('resolveRefundAmount throws for a positive partial refund requirement', () => {
  assert.throws(() => resolveRefundAmount(0, 'partial_refund', 100), /REFUND_AMOUNT_REQUIRED/);
});

test('validateRefundAmount rejects zero and over-refund values', () => {
  assert.equal(validateRefundAmount(0, 100), 'REFUND_AMOUNT_REQUIRED');
  assert.equal(validateRefundAmount(101, 100), 'REFUND_AMOUNT_EXCEEDS_ORDER');
  assert.equal(validateRefundAmount(100, 100), null);
});

test('buildCampaignPerformance calculates net, gross, refund rate and ROI', () => {
  const item = buildCampaignPerformance({
    id: 'c1',
    name: '新计划',
    status: 'active',
    spend: '1000.5',
    storedGmv: '2600',
    orders: '12',
    netGmv: '2400',
    refundAmount: '300',
    updatedAt: '2026-09-15T10:00:00.000Z',
  });

  assert.equal(item.spend, 1000.5);
  assert.equal(item.netGmv, 2400);
  assert.equal(item.grossGmv, 2700);
  assert.equal(item.refundRate, 11.11);
  assert.equal(item.roi, 2.399);
});

test('summarizeCampaignPerformance aggregates money and recomputes rates', () => {
  const summary = summarizeCampaignPerformance([
    buildCampaignPerformance({ id: 'c1', name: 'A', status: 'active', spend: '200', storedGmv: '300', orders: '2', netGmv: '180', refundAmount: '20', updatedAt: null }),
    buildCampaignPerformance({ id: 'c2', name: 'B', status: 'paused', spend: '300', storedGmv: '500', orders: '3', netGmv: '440', refundAmount: '60', updatedAt: null }),
  ]);

  assert.equal(summary.spend, 500);
  assert.equal(summary.orders, 5);
  assert.equal(summary.netGmv, 620);
  assert.equal(summary.grossGmv, 700);
  assert.equal(summary.refundAmount, 80);
  assert.equal(summary.refundRate, 11.43);
  assert.equal(summary.roi, 1.24);
});
