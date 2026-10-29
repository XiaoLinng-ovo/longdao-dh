import test from 'node:test';
import assert from 'node:assert/strict';
import { collectedBounds } from '../apps/server/src/modules/product-selection/collected-values.ts';
import { computeShortVideoScore } from '../apps/server/src/modules/product-selection/scoring.ts';
import { compareVideoMaterials, scoreVideoMaterial, scoreVideoPool } from '../apps/server/src/modules/video-scoring.ts';

const now = new Date('2026-10-15T12:00:00Z');
const video = (id = 'v1', metadata = {}) => ({ id, productId: 'p1', views: 100_000, conversionRate: 5,
  metadata: { creatorFollowers: 40_000, settlementAmountRaw: '6万+', publishedAt: '2026-10-01T12:00:00Z', ...metadata } });

test('collected ranges preserve units, exactness and lower bounds', () => {
  assert.deepEqual(collectedBounds('10万-50万'), { low: 100_000, high: 500_000, exact: false });
  assert.deepEqual(collectedBounds('2.5%~5%'), { low: 2.5, high: 5, exact: false });
  assert.deepEqual(collectedBounds('25万+'), { low: 250_000, high: null, exact: false });
  assert.deepEqual(collectedBounds('0-10'), { low: 0, high: 10, exact: false });
  assert.equal(collectedBounds('未采集'), null);
});

test('all video settlement thresholds use strict greater-than, and fan scores cap at 100', () => {
  for (const [amount, expected] of [[50, 0], [50.01, 50], [100, 50], [100.01, 60], [200, 60], [200.01, 70], [300, 70], [300.01, 80], [500, 80], [500.01, 90], [1000, 90], [1000.01, 100]]) {
    const scored = computeShortVideoScore({ creatorFollowers: 0, videoSettlementYuan: amount, totalPlayCountK: 1 });
    assert.equal(scored.settlementPerThousandPlaysScore, expected);
    assert.equal(scored.creatorFollowersScore, 100);
    assert.ok(scored.total! <= 100);
  }
});

test('video score uses 40/60 weights, marks estimates and never borrows the old views/duration formula', () => {
  const scored = scoreVideoMaterial(video(), now);
  assert.equal(scored.score, 82);
  assert.equal(scored.metadata.scoring.settlementPerThousandPlays, 600);
  assert.deepEqual(scored.metadata.scoring.estimatedFields, ['videoSettlementYuan']);
  const unknown = scoreVideoMaterial(video('v2', { creatorFollowers: 60_000, score: 808 }), now);
  assert.equal(unknown.score, null);
  assert.ok(unknown.metadata.scoring.missingFields.includes('creatorFollowersRuleAbove50000Unspecified'));
});

test('sorts before pagination with null scores last and valid conversion intervals by labelled lower bound', () => {
  const rows = [video('a', { creatorFollowers: 60000 }), video('b', { conversionRateRaw: '2.5%~5%' }),
    video('c', { creatorFollowers: 10000, conversionRateRaw: '10%~15%' }), video('d', { conversionRateRaw: '12866%' })];
  const ranked = rows.map((row) => scoreVideoMaterial(row, now)).sort((a, b) => compareVideoMaterials(a, b));
  assert.deepEqual(ranked.map((row) => row.id), ['c', 'b', 'd', 'a']);
  assert.deepEqual([...ranked].sort((a, b) => compareVideoMaterials(a, b, 'conversion')).map((row) => row.id), ['c', 'a', 'b', 'd']);
  assert.equal(scoreVideoMaterial(rows[3], now).metadata.conversionBounds, null);
});

test('qualifies top five per product only after date, views, merchant and exact conversion checks', () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ ...video(`v${i}`, { isMerchantAccount: false }), conversionRate: 30 - i }));
  const result = scoreVideoPool(rows, now);
  assert.deepEqual(result.map((row) => row.metadata.selectionRule.conversionRankScore), [100, 90, 80, 70, 60, null]);
  assert.equal(result.filter((row) => row.metadata.selectionRule.topFiveQualified).length, 5);
  const uncertain = scoreVideoPool([...rows, video('merchant-unknown')], now);
  assert.equal(uncertain.filter((row) => row.metadata.selectionRule.topFiveQualified).length, 0);
  const range = scoreVideoPool([...rows, video('interval', { isMerchantAccount: false, conversionRateRaw: '30%~35%' })], now);
  assert.equal(range.filter((row) => row.metadata.selectionRule.topFiveQualified).length, 0);
  const old = scoreVideoMaterial(video('old', { publishedAt: '2026-08-01T00:00:00Z' }), now);
  assert.ok(old.metadata.selectionRule.failures.includes('outsideRecent30Days'));
  assert.ok(scoreVideoMaterial({ ...video(), views: 99999 }, now).metadata.selectionRule.failures.includes('viewsBelow100000'));
  assert.ok(scoreVideoMaterial(video('merchant', { isMerchantAccount: true }), now).metadata.selectionRule.failures.includes('merchantAccount'));
});
