import type { ProductFilters } from '../../features/workspace/types';

export const coverColors: Record<string, string> = {
  美妆: '#ffb3c1',
  服饰: '#c6b4ff',
  食品: '#d7b58c',
  家居: '#b7e2d2',
};

const normalizeSelectionValue = (value: string): string | undefined => {
  const normalized = value.trim();
  return normalized && !normalized.startsWith('全部') ? normalized : undefined;
};

export function toFilters(
  industry: string,
  category: string,
  keyword: string,
  period: string,
  subcategory: string,
  leafCategory: string,
  leaderboard = 'rank',
  priceRange = '全部GMV',
): ProductFilters {
  const categoryPath = [industry, category, subcategory, leafCategory]
    .map(normalizeSelectionValue)
    .filter((value): value is string => Boolean(value));

  return {
    // “全部行业”是 UI 占位值，不能作为真实行业传给后端。
    industry: normalizeSelectionValue(industry),
    category: normalizeSelectionValue(category),
    subcategory: normalizeSelectionValue(subcategory),
    leafCategory: normalizeSelectionValue(leafCategory),
    categoryPath,
    leaderboard,
    period: period === '近30天' ? '30d' : '7d',
    keyword,
    priceRange,
  };
}

export function leaderboardLabel(leaderboard: string): string {
  return leaderboard === 'settlement' ? '结算榜' : leaderboard === 'gmv' ? 'GMV榜' : leaderboard === 'sales' ? '销量榜' : leaderboard === 'growth' ? '趋势榜' : '综合评分榜';
}

export function leaderboardDescription(leaderboard: string): string {
  return leaderboard === 'settlement' ? '按结算金额排序' : leaderboard === 'gmv' ? '按成交金额排序' : leaderboard === 'sales' ? '按销量排序' : leaderboard === 'growth' ? '按增长率排序' : '按加权综合得分排序';
}
