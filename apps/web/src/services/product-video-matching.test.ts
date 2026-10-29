import { describe, expect, it } from 'vitest';
import type { VideoMaterial } from '../features/workspace/types';
import { associateVideosWithSelection, filterVideosBySelectedProducts, normalizeProductId, productIdsMatch, videoMatchesSelectedProducts, type SelectionVideoContext } from './product-video-matching';

const video = (productId: string, productUrl?: string): VideoMaterial => ({
  id: productId,
  productId,
  productUrl,
  title: productId,
  creatorName: '测试达人',
  platform: '抖音',
  views: 1,
  conversionRate: 1,
  durationSeconds: 1,
  sourceUrl: `https://www.douyin.com/video/${productId}`,
});

describe('product-video-matching', () => {
  it('normalizes imported 巨量百应 product IDs', () => {
    expect(normalizeProductId('buyin-product-123')).toBe('123');
    expect(normalizeProductId('123')).toBe('123');
  });

  it('matches an imported ID to the selected numeric product ID', () => {
    expect(videoMatchesSelectedProducts(video('buyin-product-123'), ['123'])).toBe(true);
    expect(videoMatchesSelectedProducts(video('buyin-product-456'), ['123'])).toBe(false);
  });

  it('can match a product ID embedded in the source product URL', () => {
    expect(videoMatchesSelectedProducts(video('opaque-id', 'https://buyin.jinritemai.com/merch-promoting?id=123'), ['123'])).toBe(true);
  });

  it('never falls back to another product', () => {
    expect(filterVideosBySelectedProducts([video('buyin-product-1'), video('buyin-product-2')], ['1']).map((item) => item.productId))
      .toEqual(['buyin-product-1']);
    expect(filterVideosBySelectedProducts([video('buyin-product-1')], ['missing'])).toEqual([]);
  });
});


const contextProduct = (overrides: Partial<SelectionVideoContext> = {}): SelectionVideoContext => ({
  selectedId: 'doubao-baiying:hash', productId: 'platform-uuid', externalId: 'doubao-baiying:hash',
  title: '蓝牙耳机完整标题', categoryPath: ['3C数码'], sourceProductId: null, productUrl: null, allowTitleMatch: true,
  ...overrides,
});
const sourceVideo = (overrides: Partial<VideoMaterial> = {}): VideoMaterial => ({ ...video('buyin-product-123'), productName: '蓝牙耳机完整标题', categoryPath: '3C数码 > 耳机', ...overrides });

describe('imported product context association', () => {
  it('resolves platform UUID and imported hash via the original product ID without changing source identity', () => {
    const [item] = associateVideosWithSelection([sourceVideo()], [contextProduct({ sourceProductId: '123' })]);
    expect(item.productId).toBe('buyin-product-123');
    expect(item.matchedProductIds).toEqual(['doubao-baiying:hash']);
    expect(item.matchBasis).toBe('product_id');
    expect(videoMatchesSelectedProducts(item, ['doubao-baiying:hash'])).toBe(true);
    expect(videoMatchesSelectedProducts(item, ['other-hash'])).toBe(false);
  });
  it('only returns same-title/same-category unique candidates, explicitly marked as unverified', () => {
    const [item] = associateVideosWithSelection([sourceVideo()], [contextProduct()]);
    expect(item.matchBasis).toBe('exact_title_category');
    expect(associateVideosWithSelection([sourceVideo({ productName: '枕头' })], [contextProduct()])).toEqual([]);
    expect(associateVideosWithSelection([sourceVideo({ categoryPath: '其他类目 > 耳机' })], [contextProduct()])).toEqual([]);
    expect(associateVideosWithSelection([sourceVideo()], [contextProduct({ allowTitleMatch: false })])).toEqual([]);
  });
  it('rejects ambiguous source products even when a filtered library hides the other product', () => {
    const library = [sourceVideo(), sourceVideo({ id: 'v2', productId: 'buyin-product-456' })];
    expect(associateVideosWithSelection([library[0]], [contextProduct()], library)).toEqual([]);
  });
  it('does not override a known conflicting source ID or URL using a matching title', () => {
    expect(associateVideosWithSelection([sourceVideo()], [contextProduct({ sourceProductId: '999' })])).toEqual([]);
    expect(associateVideosWithSelection([sourceVideo()], [contextProduct({ productUrl: 'https://buyin.jinritemai.com/product?id=999' })])).toEqual([]);
  });
  it('reads product identifiers inside Feigua hash-route URLs', () => {
    expect(productIdsMatch('https://example.test/app/#/goods-detail/index?gid=actual-id', 'actual-id')).toBe(true);
    const [item] = associateVideosWithSelection([sourceVideo()], [contextProduct({ productUrl: 'https://buyin.jinritemai.com/dashboard?id=123' })]);
    expect(item.matchBasis).toBe('product_id');
  });
});
