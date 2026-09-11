import type { ProductFilters } from '../../features/workspace/types';

export const categories = ['全部类目', '美妆', '服饰', '食品', '家居'] as const;

export const industryGroups = [
  ['超级立减 / 抢省钱补贴 / 领省钱补贴 / 热销榜单 / 热搜速递', '食品'],
  ['电脑 / 配件 / 办公 / 文具', '数码'],
  ['工业品 / 商业 / 农业 / 定制', '工业品'],
  ['家电 / 手机 / 通信 / 数码 / 热卖频道', '家电'],
  ['家具 / 家装 / 家居 / 厨具 / 热卖频道', '家居'],
  ['女装 / 男装 / 内衣 / 配饰 / 热卖频道', '服饰'],
  ['女鞋 / 男鞋 / 运动 / 户外 / 热卖频道', '运动'],
  ['汽车 / 珠宝 / 文玩 / 箱包', '汽车'],
  ['食品 / 鲜花 / 酒水 / 健康 / 热卖频道 / 酒类 / 生鲜', '食品'],
  ['母婴 / 童装 / 玩具 / 宠物 / 潮玩', '母婴'],
  ['美妆 / 个护 / 娱乐 / 图书', '美妆'],
] as const;

export const subcategories: Record<string, string[]> = {
  美妆: ['全部子类目', '彩妆', '护肤'],
  服饰: ['全部子类目', '配件'],
  食品: ['全部子类目', '饮品', '乳品'],
  家居: ['全部子类目', '清洁'],
};

export const leafCategories: Record<string, string[]> = {
  彩妆: ['全部三级类目', '腮红'],
  护肤: ['全部三级类目', '精华'],
  配件: ['全部三级类目', '防晒伞'],
  饮品: ['全部三级类目', '咖啡'],
  乳品: ['全部三级类目', '牛奶'],
  清洁: ['全部三级类目', '洗地机'],
};

export const coverColors: Record<string, string> = {
  美妆: '#ffb3c1',
  服饰: '#c6b4ff',
  食品: '#d7b58c',
  家居: '#b7e2d2',
};

export function toFilters(
  category: string,
  keyword: string,
  period: string,
  subcategory: string,
  leafCategory: string,
  leaderboard = 'rank',
  priceRange = '全部GMV',
): ProductFilters {
  return {
    categoryPath: [category, subcategory, leafCategory].filter((value) => !value.startsWith('全部')),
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
