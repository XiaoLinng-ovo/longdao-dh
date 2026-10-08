import test from 'node:test';
import assert from 'node:assert/strict';
import { computeProductSelectionScore, computeShortVideoScore, scoreProductSelectionPool } from '../apps/server/src/modules/product-selection/scoring.js';
import { deriveCreatorCount, deriveObservedTotalPlayCountK, deriveTotalPlayCountK } from '../apps/server/src/modules/product-selection/providers/imported-product-store.js';

test('按图二计算商品加权总分', () => {
    const result = computeProductSelectionScore({
      recentMonthSettlementWan: 200,
      recentWeekSettlementWan: 60,
      categorySettlementWan: 100,
      totalPlayCountK: 100,
      categoryEfficiencyRank: 1,
      categoryTopN: 10,
    });
    assert.equal(result.recentMonthSettlementScore, 55);
    assert.ok(Math.abs((result.recentWeekShare ?? 0) - 0.3) < 1e-10);
    assert.equal(result.recentWeekShareScore, 60);
    assert.equal(result.categorySettlementPerThousandPlays, 10000);
    assert.equal(result.categoryEfficiencyScore, 100);
    assert.equal(result.total, 74.5);
    assert.deepEqual(result.missingFields, []);
});

test('按图三计算千次播放结算分并保留缺失输入', () => {
    const result = computeShortVideoScore({ creatorFollowers: 40000, videoSettlementYuan: 600, totalPlayCountK: 1 });
    assert.equal(result.creatorFollowersScore, 70);
    assert.equal(result.settlementPerThousandPlays, 600);
    assert.equal(result.settlementPerThousandPlaysScore, 90);
    assert.equal(result.total, 82);
    assert.deepEqual(result.missingFields, []);
});


test('图二各项门槛和封顶按截图执行', () => {
  const atMonthThreshold = computeProductSelectionScore({
    recentMonthSettlementWan: 150,
    recentWeekSettlementWan: 37.5,
    categorySettlementWan: 10,
    totalPlayCountK: 1,
    categoryEfficiencyRank: 10,
  });
  assert.equal(atMonthThreshold.recentMonthSettlementScore, 50);
  assert.equal(atMonthThreshold.recentWeekShareScore, 50);
  assert.equal(atMonthThreshold.categoryEfficiencyScore, 10);
  assert.equal(atMonthThreshold.total, 34);

  const capped = computeProductSelectionScore({
    recentMonthSettlementWan: 700,
    recentWeekSettlementWan: 280,
    categorySettlementWan: 10,
    totalPlayCountK: 1,
    categoryEfficiencyRank: 1,
  });
  assert.equal(capped.recentMonthSettlementScore, 100);
  assert.equal(capped.recentWeekShareScore, 100);
  assert.equal(capped.categoryEfficiencyScore, 100);
  assert.equal(capped.total, 100);
});

test('短视频评分按严格大于档位，5万粉以上不臆造分数', () => {
  const atBoundary = computeShortVideoScore({ creatorFollowers: 40_000, videoSettlementYuan: 1_000, totalPlayCountK: 1 });
  assert.equal(atBoundary.creatorFollowersScore, 70);
  assert.equal(atBoundary.settlementPerThousandPlaysScore, 90);
  assert.equal(atBoundary.total, 82);

  const unspecifiedFollowerRule = computeShortVideoScore({ creatorFollowers: 60_000, videoSettlementYuan: 1_001, totalPlayCountK: 1 });
  assert.equal(unspecifiedFollowerRule.creatorFollowersScore, null);
  assert.equal(unspecifiedFollowerRule.settlementPerThousandPlaysScore, 100);
  assert.equal(unspecifiedFollowerRule.total, null);
  assert.ok(unspecifiedFollowerRule.missingFields.includes('creatorFollowersRuleAbove50000Unspecified'));
});

test('类目效率按结算金额/千次播放重新排名，不复用视频榜单rank', () => {
  const products = [
    { id: 'low-eff', workspaceId: 'w', title: 'A', categoryPath: ['家居'], categoryIds: [], industry: '家居', price: null, gmv: null, sales: null, commissionRate: null, settlement: null, conversionRate: null, growth: null, roi: null, score: null, imageUrl: null, source: 'doubao_search' as const, rank: 1, tags: [], metrics: { recentMonthSettlementWan: 200, recentWeekSettlementWan: 60, categorySettlementWan: 10, totalPlayCountK: 10 }, metadata: {} },
    { id: 'high-eff', workspaceId: 'w', title: 'B', categoryPath: ['家居'], categoryIds: [], industry: '家居', price: null, gmv: null, sales: null, commissionRate: null, settlement: null, conversionRate: null, growth: null, roi: null, score: null, imageUrl: null, source: 'doubao_search' as const, rank: 20, tags: [], metrics: { recentMonthSettlementWan: 200, recentWeekSettlementWan: 60, categorySettlementWan: 10, totalPlayCountK: 1 }, metadata: {} },
  ];
  const scored = scoreProductSelectionPool(products);
  assert.equal(scored.find((product) => product.id === 'high-eff')?.metrics.categoryEfficiencyRank, 1);
  assert.equal(scored.find((product) => product.id === 'low-eff')?.metrics.categoryEfficiencyRank, 2);
  assert.equal(scored.find((product) => product.id === 'high-eff')?.score, 74.5);
});

test('总播放量按完整去重视频列表相加；达人数量按作者去重', () => {
  const videos = [
    { videoId: 'v1', playCount: 1_000_000, authorName: '同一达人' },
    { videoId: 'v1', playCount: 1_000_000, authorName: '同一达人' },
    { videoId: 'v2', playCount: 500_000, authorName: '另一达人' },
  ];
  assert.equal(deriveTotalPlayCountK(null, videos, 2), 1_500);
  assert.equal(deriveCreatorCount(null, videos, 2), 2);
  assert.equal(deriveTotalPlayCountK(null, videos.slice(0, 1), 3), null);
  assert.equal(deriveCreatorCount(null, [{ videoId: 'v1' }], 1), null);
});


test('播放量带“+”或区间时只展示采集下限，不作为精确排名分母', () => {
  const videos = [
    { videoId: 'v1', playCountRaw: '1000万+', playCount: 10_000_000 },
    { videoId: 'v2', playCountRaw: '500万+', playCount: 5_000_000 },
  ];
  assert.equal(deriveTotalPlayCountK(null, videos, 2), null);
  assert.equal(deriveTotalPlayCountK(null, [], null, videos[0]), null);
  assert.deepEqual(deriveObservedTotalPlayCountK(videos, 2), {
    exactK: null,
    observedK: 15_000,
    isLowerBound: true,
    observedVideoCount: 2,
  });
});

test('完整且无近似符号的播放量可以精确合计', () => {
  const videos = [
    { videoId: 'v1', playCountRaw: '100万', playCount: 1_000_000 },
    { videoId: 'v2', playCountRaw: '500000', playCount: 500_000 },
  ];
  assert.equal(deriveTotalPlayCountK(null, videos, 2), 1_500);
});
