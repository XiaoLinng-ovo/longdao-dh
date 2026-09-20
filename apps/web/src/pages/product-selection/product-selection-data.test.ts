import { describe, expect, it } from 'vitest';
import { toFilters } from './product-selection-data';

describe('toFilters', () => {
  it('不会把全部占位值传给查询接口', () => {
    expect(toFilters('全部行业', '全部一级类目', '', '近7天', '全部二级类目', '全部三级类目')).toEqual({
      industry: undefined,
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
      categoryPath: ['办公', '办公设备'],
      leaderboard: 'gmv',
      period: '30d',
      keyword: '',
      priceRange: '50-200K',
    });
  });
});
