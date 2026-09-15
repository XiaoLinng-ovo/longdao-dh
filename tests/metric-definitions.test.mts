import { test } from 'node:test';
import assert from 'node:assert/strict';

import { metricDefinitions, metricFreshness, netGmv, moneyMinor } from '../apps/server/src/modules/metric-definitions.ts';

test('metric definitions fix the required analytical口径', () => {
  assert.ok(metricDefinitions.length >= 4);
  const keys = metricDefinitions.map((definition) => definition.key);
  assert.ok(keys.includes('overall_roi'));
  assert.ok(keys.includes('content_conversion_rate'));
  assert.ok(keys.includes('budget_usage_rate'));
  assert.ok(keys.includes('material_output_efficiency'));
  for (const definition of metricDefinitions) {
    assert.ok(definition.source.length > 0);
    assert.ok(definition.attributionWindow.length > 0);
    assert.ok(definition.dedupRule.length > 0);
    assert.ok(definition.refundHandling.length > 0);
    assert.ok(['realtime', 'delayed', 'estimated'].includes(definition.freshness));
  }
});

test('metricFreshness classifies recent data as realtime', () => {
  const now = new Date('2026-09-14T12:00:00.000Z');
  assert.equal(metricFreshness(new Date('2026-09-14T11:58:00.000Z'), now), 'realtime');
});

test('metricFreshness classifies day-old data as delayed', () => {
  const now = new Date('2026-09-14T12:00:00.000Z');
  assert.equal(metricFreshness(new Date('2026-09-14T10:00:00.000Z'), now), 'delayed');
});

test('metricFreshness classifies stale or missing data as estimated', () => {
  const now = new Date('2026-09-14T12:00:00.000Z');
  assert.equal(metricFreshness(new Date('2026-09-10T12:00:00.000Z'), now), 'estimated');
  assert.equal(metricFreshness(null, now), 'estimated');
  assert.equal(metricFreshness(undefined, now), 'estimated');
});

test('netGmv subtracts refunds without going negative', () => {
  assert.equal(netGmv(1000, 250), 750);
  assert.equal(netGmv(100, 200), 0);
});

test('moneyMinor converts currency to integer minor units', () => {
  assert.equal(moneyMinor(12.345), 1235);
  assert.equal(moneyMinor(0.1), 10);
  assert.equal(moneyMinor(Number.NaN), 0);
});
