import { describe, expect, it, vi } from 'vitest';
import type { Product, ProductFilters, ProductSelectionPage } from '../../features/workspace/types';
import { collectLeaderboardProductIds } from './product-selection-bulk';

const filters: ProductFilters = { industry: '数码', categoryPath: ['数码', '耳机'], leaderboard: 'sales', period: '30d', keyword: 'AI', priceRange: '200-500K' };
const products: Product[] = Array.from({ length: 356 }, (_, index) => ({ id: 'p' + (index + 1), name: '商品' + (index + 1), category: '数码', subcategory: '耳机', leafCategory: '', gmv: 1000, growth: 1, conversionRate: 1, sales: 10 }));
function paginated(page: number, pageSize = 20): ProductSelectionPage {
  return { items: products.slice((page - 1) * pageSize, page * pageSize), total: products.length, page, pageSize, totalPages: Math.ceil(products.length / pageSize), hasNextPage: page * pageSize < products.length, hasPreviousPage: page > 1, source: 'server' };
}

describe('collectLeaderboardProductIds', () => {
  it('loads all 356 distinct products from all 18 pages with unchanged filters', async () => {
    const list = vi.fn(async (input) => paginated(input.page));
    expect(await collectLeaderboardProductIds(list, filters, 20, () => true)).toEqual(products.map((item) => item.id));
    expect(list).toHaveBeenCalledTimes(18);
    for (let page = 1; page <= 18; page += 1) {
      expect(list).toHaveBeenNthCalledWith(page, { ...filters, page, pageSize: 20 });
    }
  });

  it('uses the server actual page size instead of skipping capped pages', async () => {
    const list = vi.fn(async (input) => paginated(input.page, 10));
    expect(await collectLeaderboardProductIds(list, filters, 20, () => true)).toHaveLength(356);
    expect(list).toHaveBeenNthCalledWith(2, { ...filters, page: 2, pageSize: 10 });
    expect(list).toHaveBeenCalledTimes(36);
  });

  it('supports and deduplicates full arrays without truncating at 20 or re-fetching', async () => {
    const list = vi.fn().mockResolvedValue([...products, products[0]]);
    expect(await collectLeaderboardProductIds(list, filters, 20, () => true)).toEqual(products.map((item) => item.id));
    expect(list).toHaveBeenCalledOnce();
  });

  it('rejects repeated/missing products instead of returning a partial selection', async () => {
    const list = vi.fn(async (input) => ({ ...paginated(input.page), items: products.slice(0, 20) }));
    await expect(collectLeaderboardProductIds(list, filters, 20, () => true)).rejects.toThrow('实际获取 20 个');
  });

  it('propagates a failed later page and never returns partial ids', async () => {
    const list = vi.fn(async (input) => {
      if (input.page === 3) throw new Error('网络错误');
      return paginated(input.page);
    });
    await expect(collectLeaderboardProductIds(list, filters, 20, () => true)).rejects.toThrow('网络错误');
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('stops fetching more pages when the selection request becomes stale', async () => {
    let active = true;
    const list = vi.fn(async (input) => {
      if (input.page === 2) active = false;
      return paginated(input.page);
    });
    expect(await collectLeaderboardProductIds(list, filters, 20, () => active)).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('rejects pagination or totals changing mid-request', async () => {
    const list = vi.fn(async (input) => ({ ...paginated(input.page), total: input.page === 1 ? 356 : 357 }));
    await expect(collectLeaderboardProductIds(list, filters, 20, () => true)).rejects.toThrow('榜单数据或分页发生变化');
  });
});
