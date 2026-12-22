import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUYIN_CATEGORIES, requireBuyinCategory } from '../apps/server/src/modules/buyin-categories.ts';
import { validateProductBundle, type ProductBundle } from '../apps/server/src/modules/buyin-product-delivery.ts';
import { normalizeBuyinCollectionConfig } from '../apps/server/src/modules/buyin-collection.ts';

export const config = { ...normalizeBuyinCollectionConfig({ industries: '4', subcategories: '1000003282', productsPerTarget: 2, videosPerProduct: 1 }), deliveryMode: 'per-product-v1' as const };
export function bundle(id = '123456'): ProductBundle {
  const common = { '商品ID': id, '行业类目': '服装', '一级类目ID': '4', '二级类目': '服装', '二级类目ID': '1000003282' };
  return { type: 'product', productId: id, periods: config.timeRanges.map((timeRange) => ({ timeRange, sourceExhausted: true, totalVideos: 1,
    product: { ...common, '商品标题': '测试商品', '详情状态': 'OK', '价格': '19', '销量': '100' },
    videos: [{ ...common, '视频ID': '7690847101840456063', '视频封面': 'https://example.invalid/fixture.jpg', '发布时间': '2026-11-01 10:00:00', '播放量': '100', '视频时长(秒)': '10' }],
  })) };
}

export const rankingConfig = { ...config, deliveryMode: 'per-ranking-product-v2' as const };

export function rankingBundle(id: string, rankingPeriod: '3' | '4'): ProductBundle {
  const input = bundle(id);
  return { ...input, rankingPeriod, periods: input.periods.filter(period => period.timeRange === rankingPeriod) };
}

test('only one approved second-level category is accepted, without fallback', () => {
  assert.ok(BUYIN_CATEGORIES.length > 30);
  assert.equal(new Set(BUYIN_CATEGORIES.map((c) => c.id)).size, BUYIN_CATEGORIES.length);
  for (const input of [{}, { industries: 'all', subcategories: 'all' }, { industries: '4,7', subcategories: '1000003282' }, { industries: '7', subcategories: '1000003282' }, { industries: '4', subcategories: '自定义' }]) {
    assert.throws(() => requireBuyinCategory(input), /BUYIN_CATEGORY_REQUIRED/);
  }
  assert.equal(requireBuyinCategory(config).id, config.subcategories);
});

test('bundle must include each selected period exactly once and never another category', () => {
  assert.equal(validateProductBundle(bundle(), config).productId, '123456');
  const missing = bundle(); missing.periods.pop();
  assert.throws(() => validateProductBundle(missing, config));
  const duplicate = bundle(); duplicate.periods[1].timeRange = '3';
  assert.throws(() => validateProductBundle(duplicate, config));
  const outside = bundle(); outside.periods[1].videos[0]['二级类目ID'] = '1000005069';
  assert.throws(() => validateProductBundle(outside, config), /SCOPE_MISMATCH/);
});

test('ranking delivery accepts only a single matching selected period', () => {
  const week = rankingBundle('123456', '3');
  const month = rankingBundle('123456', '4');
  assert.equal(validateProductBundle(week, rankingConfig).rankingPeriod, '3');
  assert.equal(validateProductBundle(month, rankingConfig).rankingPeriod, '4');
  const weekOnly = { ...rankingConfig, timeRanges: ['3' as const] };
  assert.equal(validateProductBundle(week, weekOnly).rankingPeriod, '3');
  assert.throws(() => validateProductBundle(month, weekOnly), /BUYIN_INVALID_PRODUCT_BUNDLE/);
  assert.throws(() => validateProductBundle(bundle(), rankingConfig), /BUYIN_INVALID_PRODUCT_BUNDLE/);
  assert.throws(() => validateProductBundle({ ...week, periods: month.periods }, rankingConfig), /BUYIN_INVALID_PRODUCT_BUNDLE/);
});

test('fewer than target videos are accepted once the source confirms exhaustion', () => {
  const wide = { ...config, videosPerProduct: 3 };
  const input = bundle();
  for (const period of input.periods) {
    period.sourceExhausted = true; period.totalVideos = null;
    period.videos = [{ ...period.videos[0] }];
  }
  assert.equal(validateProductBundle(input, wide).periods[0].videos.length, 1);
  input.periods[0].videos.push({ ...input.periods[0].videos[0], '视频ID': '7690847101840456064' });
  assert.equal(validateProductBundle(input, wide).periods[0].videos.length, 2);
  input.periods[0].totalVideos = 3;
  assert.throws(() => validateProductBundle(input, wide), /VIDEO_INCOMPLETE/);
  input.periods[0].totalVideos = 2;
  assert.equal(validateProductBundle(input, wide).periods[0].videos.length, 2);
  input.periods[0].sourceExhausted = false;
  assert.throws(() => validateProductBundle(input, wide), /VIDEO_INCOMPLETE/);
});

test('fewer than the configured target are kept as-is when the source is exhausted', () => {
  const wide = { ...config, videosPerProduct: 20 };
  const input = bundle();
  for (const period of input.periods) {
    period.sourceExhausted = true; period.totalVideos = null;
    period.videos = [{ ...period.videos[0], '视频ID': '7690847101840456063' }];
  }
  const accepted = validateProductBundle(input, wide);
  assert.equal(accepted.periods[0].videos.length, 1);
  assert.equal(accepted.periods[0].totalVideos, null);
  assert.equal(accepted.periods[0].sourceExhausted, true);
});

test('incomplete or unconfirmed empty videos cannot be committed', () => {
  const input = bundle(); input.periods[0].videos = []; input.periods[0].totalVideos = null;
  assert.throws(() => validateProductBundle(input, config), /EMPTY_UNCONFIRMED/);
  input.periods[0].sourceExhausted = false;
  assert.throws(() => validateProductBundle(input, config), /VIDEO_INCOMPLETE/);
  input.periods[0].sourceExhausted = true; input.periods[0].totalVideos = 0;
  assert.equal(validateProductBundle(input, config).periods[0].videos.length, 0);
});
