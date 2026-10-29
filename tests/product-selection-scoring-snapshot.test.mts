import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotProductScores } from '../apps/server/src/modules/product-selection/scoring-snapshot.ts';
import type { ProductSelectionProduct } from '../apps/server/src/modules/product-selection/types.ts';

const firstTime = '2026-10-16T01:00:00.000Z';
const nextTime = '2026-10-16T02:00:00.000Z';
function product(id: string, industry = '食品饮料', plays = 1): ProductSelectionProduct {
  return { id, workspaceId: 'w', title: id, categoryPath: [industry, id], categoryIds: [], industry,
    price: 10, gmv: 100, sales: 10, commissionRate: 5, settlement: 20, conversionRate: 2,
    growth: null, roi: null, score: null, imageUrl: null, source: 'doubao_search', rank: 99, tags: [],
    metrics: { recentMonthSettlementWan: 200, recentWeekSettlementWan: 60, categorySettlementWan: 10, totalPlayCountK: plays },
    metadata: {} };
}
const pool = () => [product('a'), product('b', '食品饮料', 2), product('c', '服装')];

test('saved industry scores and timestamps survive ordering, display changes and JSONB object key ordering', () => {
  const products = pool();
  products[0].metadata.rawCollection = { periodMetrics: { '30d': { settlement: '200万', sales: 20 }, '7d': { settlement: '60万' } } };
  const original = structuredClone(products);
  const first = snapshotProductScores(products, undefined, { now: () => firstTime });
  assert.deepEqual(products, original);
  assert.deepEqual(first.products.map((item) => item.metrics.categoryEfficiencyRank), [1, 2, 1]);
  assert.deepEqual(first.products.map((item) => item.score), [74.5, 70.5, 74.5]);
  const roundTrip = JSON.parse(JSON.stringify(first.snapshot));
  const changedDisplay = products.map((item) => ({ ...item, price: 55, rank: 3,
    metadata: { ...item.metadata, dataPeriod: '近30天', importedAt: nextTime, scoringUpdatedAt: nextTime } }));
  changedDisplay[0].metadata.rawCollection = { periodMetrics: { '7d': { settlement: '60万' }, '30d': { sales: 20, settlement: '200万' } } };
  const second = snapshotProductScores(changedDisplay.reverse(), roundTrip, { now: () => { throw new Error('must reuse snapshot'); } });
  assert.equal(second.changed, false);
  assert.deepEqual(second.snapshot, first.snapshot);
  for (const item of second.products) {
    assert.equal(item.metadata.scoringUpdatedAt, firstTime);
    assert.equal(item.score, first.products.find((previous) => previous.id === item.id)!.score);
  }
});

test('changed collection inputs refresh only the affected industry', () => {
  const products = pool();
  const first = snapshotProductScores(products, undefined, { now: () => firstTime });
  products[1].metrics.totalPlayCountK = 0.5;
  const second = snapshotProductScores(products, first.snapshot, { now: () => nextTime });
  assert.equal(second.changed, true);
  assert.deepEqual(second.products.map((item) => item.metrics.categoryEfficiencyRank), [2, 1, 1]);
  assert.deepEqual(second.products.map((item) => item.metadata.scoringUpdatedAt), [nextTime, nextTime, firstTime]);
  assert.deepEqual(second.products.map((item) => item.score), [70.5, 74.5, 74.5]);
});

test('additions, removals and industry moves refresh the corresponding ranking baselines', () => {
  const products = pool();
  const first = snapshotProductScores(products, undefined, { now: () => firstTime });
  const added = snapshotProductScores([...products, product('d', '食品饮料', 0.1)], first.snapshot, { now: () => nextTime });
  assert.deepEqual(added.products.map((item) => item.metrics.categoryEfficiencyRank), [2, 3, 1, 1]);
  assert.equal(added.snapshot.industries['服装'].updatedAt, firstTime);
  const removed = snapshotProductScores(products.slice(1), first.snapshot, { now: () => nextTime });
  assert.deepEqual(removed.products.map((item) => item.metrics.categoryEfficiencyRank), [1, 1]);
  assert.equal(removed.snapshot.industries['服装'].updatedAt, firstTime);
  const moved = snapshotProductScores([products[0], { ...products[1], categoryPath: ['服装'], industry: '服装' }, products[2]], first.snapshot, { now: () => nextTime });
  assert.deepEqual(moved.products.map((item) => item.metadata.scoringUpdatedAt), [nextTime, nextTime, nextTime]);
  assert.deepEqual(moved.products.map((item) => item.metrics.categoryEfficiencyRank), [1, 2, 1]);
  const empty = snapshotProductScores([], first.snapshot, { now: () => nextTime });
  assert.equal(empty.changed, true);
  assert.deepEqual(empty.snapshot.industries, {});
});

test('scoring version changes refresh all industries while missing inputs remain unscored', () => {
  const products = pool();
  products[1].metrics.totalPlayCountK = null;
  const first = snapshotProductScores(products, undefined, { now: () => firstTime });
  const second = snapshotProductScores(products, first.snapshot, { now: () => nextTime, version: 'industry-v2-test' });
  assert.equal(second.changed, true);
  assert.deepEqual(second.products.map((item) => item.metadata.scoringUpdatedAt), [nextTime, nextTime, nextTime]);
  assert.equal(second.products[1].score, null);
  assert.equal(second.products[1].metrics.categoryEfficiencyRank, null);
  assert.equal(second.products[1].metadata.scoringVersion, 'industry-v2-test');
});
