import { describe, expect, it } from 'vitest';
import { toFilters } from './product-selection-data';

describe('toFilters', () => {
  it('不会把全部占位值传给查询接口', () => {
    expect(toFilters('全部行业', '全部一级类目', '', '近7天', '全部二级类目', '全部三级类目')).toEqual({
      industry: undefined,
      category: undefined,
      subcategory: undefined,
      leafCategory: undefined,
      categoryPath: [],
      leaderboard: 'rank',
      period: '7d',
      keyword: '',
      priceRange: '全部GMV',
    });
  });

  it('保留真实选择并按层级生成类目路径', () => {
    expect(toFilters('办公', '办公设备', '', '近30天', '全部二级类目', '全部三级类目', 'gmv', '50-200K')).toEqual({
      industry: '办公',
      category: '办公设备',
      subcategory: undefined,
      leafCategory: undefined,
      categoryPath: ['办公', '办公设备'],
      leaderboard: 'gmv',
      period: '30d',
      keyword: '',
      priceRange: '50-200K',
    });
  });

  it('未选择行业或一级类目时仍保留二级类目的真实层级', () => {
    const filters = toFilters('全部行业', '全部一级类目', '', '近30天', '餐饮厨具', '全部三级类目');
    expect(filters.industry).toBeUndefined();
    expect(filters.category).toBeUndefined();
    expect(filters.subcategory).toBe('餐饮厨具');
    expect(filters.categoryPath).toEqual(['餐饮厨具']);
  });
});
