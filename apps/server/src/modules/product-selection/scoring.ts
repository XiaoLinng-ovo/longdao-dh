import type { ProductSelectionProduct } from './types.js';

export type ProductSelectionScoreInput = {
  /** 近一月结算金额，单位：万元。 */
  recentMonthSettlementWan?: number | null;
  /** 近一周结算金额，单位：万元。 */
  recentWeekSettlementWan?: number | null;
  /** 类目结算金额，单位：万元。 */
  categorySettlementWan?: number | null;
  /** 总播放量，单位：千次。例如 1000 万播放传 10000。 */
  totalPlayCountK?: number | null;
  /** 按类目结算金额/千次播放量排序后得到的名次，不是平台视频榜单名次。 */
  categoryEfficiencyRank?: number | null;
  categoryTopN?: number;
};

export type ProductSelectionScoreBreakdown = {
  recentMonthSettlementScore: number | null;
  recentWeekShare: number | null;
  recentWeekShareScore: number | null;
  categorySettlementPerThousandPlays: number | null;
  categoryEfficiencyRank: number | null;
  categoryEfficiencyScore: number | null;
  total: number | null;
  missingFields: string[];
};

export type ShortVideoScoreInput = {
  creatorFollowers?: number | null;
  /** 视频结算金额，人民币元。 */
  videoSettlementYuan?: number | null;
  /** 视频播放量，单位：千次。 */
  totalPlayCountK?: number | null;
};

export type ShortVideoScoreBreakdown = {
  creatorFollowersScore: number | null;
  settlementPerThousandPlays: number | null;
  settlementPerThousandPlaysScore: number | null;
  total: number | null;
  missingFields: string[];
};

const finitePositive = (value: number | null | undefined): number | null => {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return value >= 0 ? value : null;
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * 图二商品评分：月结算 30%，周/月结算占比 30%，类目千次播放结算效率排名 40%。
 * 未达到门槛记 0 分；真正缺少计算输入时才标记为缺失。
 */
export function computeProductSelectionScore(input: ProductSelectionScoreInput): ProductSelectionScoreBreakdown {
  const month = finitePositive(input.recentMonthSettlementWan);
  const week = finitePositive(input.recentWeekSettlementWan);
  const categorySettlement = finitePositive(input.categorySettlementWan);
  const playCountK = finitePositive(input.totalPlayCountK);
  const rank = input.categoryEfficiencyRank !== null && input.categoryEfficiencyRank !== undefined && Number.isFinite(input.categoryEfficiencyRank)
    ? Math.floor(input.categoryEfficiencyRank)
    : null;
  const topN = Math.max(1, Math.floor(input.categoryTopN ?? 10));
  const missingFields: string[] = [];

  let monthScore: number | null = null;
  if (month === null) missingFields.push('recentMonthSettlementWan');
  else monthScore = month < 150 ? 0 : Math.min(100, 50 + Math.floor((month - 150) / 50) * 5);

  let weekShare: number | null = null;
  let weekShareScore: number | null = null;
  if (month === null || week === null || month === 0) {
    if (week === null) missingFields.push('recentWeekSettlementWan');
    if (month === null) missingFields.push('recentMonthSettlementWan');
    if (month === 0) missingFields.push('recentMonthSettlementWanMustBePositive');
  } else {
    weekShare = week / month;
    weekShareScore = weekShare < 0.25 ? 0 : Math.min(100, 50 + Math.floor((weekShare - 0.25 + 1e-10) / 0.03) * 10);
  }

  let settlementPerThousand: number | null = null;
  if (categorySettlement === null) missingFields.push('categorySettlementWan');
  if (playCountK === null || playCountK === 0) missingFields.push('totalPlayCountK');
  if (categorySettlement !== null && playCountK !== null && playCountK > 0) {
    // 万元 / 千次播放 -> 人民币元/千次播放。
    settlementPerThousand = categorySettlement * 10_000 / playCountK;
  }

  let efficiencyScore: number | null = null;
  if (rank === null || rank < 1) missingFields.push('categoryEfficiencyRank');
  else efficiencyScore = rank > topN ? 0 : (topN + 1 - rank) * 10;

  const total = monthScore === null || weekShareScore === null || efficiencyScore === null
    ? null
    : Number((monthScore * 0.3 + weekShareScore * 0.3 + efficiencyScore * 0.4).toFixed(2));

  return {
    recentMonthSettlementScore: monthScore,
    recentWeekShare: weekShare,
    recentWeekShareScore: weekShareScore,
    categorySettlementPerThousandPlays: settlementPerThousand,
    categoryEfficiencyRank: rank,
    categoryEfficiencyScore: efficiencyScore,
    total,
    missingFields: [...new Set(missingFields)],
  };
}

/**
 * 图三可辨认的短视频评分规则：粉丝数分 40%，千次播放结算金额分 60%。
 * 粉丝规则只明确了 5 万及以下的计分段；高于 5 万时不擅自推导分数。
 */
export function computeShortVideoScore(input: ShortVideoScoreInput): ShortVideoScoreBreakdown {
  const followers = finitePositive(input.creatorFollowers);
  const settlement = finitePositive(input.videoSettlementYuan);
  const playCountK = finitePositive(input.totalPlayCountK);
  const missingFields: string[] = [];

  let creatorFollowersScore: number | null = null;
  if (followers === null) missingFields.push('creatorFollowers');
  else if (followers <= 50_000) creatorFollowersScore = clamp(60 + Math.floor((50_000 - followers) / 10_000) * 10, 0, 100);
  else missingFields.push('creatorFollowersRuleAbove50000Unspecified');

  let settlementPerThousand: number | null = null;
  let settlementScore: number | null = null;
  if (settlement === null) missingFields.push('videoSettlementYuan');
  if (playCountK === null || playCountK === 0) missingFields.push('totalPlayCountK');
  if (settlement !== null && playCountK !== null && playCountK > 0) {
    settlementPerThousand = settlement / playCountK;
    settlementScore = settlementPerThousand > 1_000 ? 100
      : settlementPerThousand > 500 ? 90
        : settlementPerThousand > 300 ? 80
          : settlementPerThousand > 200 ? 70
            : settlementPerThousand > 100 ? 60
              : settlementPerThousand > 50 ? 50
                : 0;
  }

  const total = creatorFollowersScore === null || settlementScore === null
    ? null
    : Number((creatorFollowersScore * 0.4 + settlementScore * 0.6).toFixed(2));
  return {
    creatorFollowersScore,
    settlementPerThousandPlays: settlementPerThousand,
    settlementPerThousandPlaysScore: settlementScore,
    total,
    missingFields: [...new Set(missingFields)],
  };
}

function metric(product: ProductSelectionProduct, key: string): number | null {
  const value = product.metrics[key];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * 对当前已采集的商品池按“类目结算金额/千次播放量”重新排名，
 * 并计算图二综合分。该排序不复用爆款视频自身的榜单 rank。
 */
export function scoreProductSelectionPool(products: ProductSelectionProduct[], categoryTopN = 10): ProductSelectionProduct[] {
  const groups = new Map<string, Array<{ index: number; efficiency: number }>>();
  products.forEach((product, index) => {
    const settlementWan = metric(product, 'categorySettlementWan');
    const playCountK = metric(product, 'totalPlayCountK');
    if (settlementWan === null || playCountK === null || playCountK === 0) return;
    const categoryKey = product.categoryPath.filter(Boolean).join(' / ') || product.industry || '未分类';
    const entries = groups.get(categoryKey) ?? [];
    entries.push({ index, efficiency: settlementWan * 10_000 / playCountK });
    groups.set(categoryKey, entries);
  });

  const ranks = new Map<number, number>();
  for (const entries of groups.values()) {
    entries.sort((a, b) => b.efficiency - a.efficiency || a.index - b.index);
    entries.forEach((entry, index) => ranks.set(entry.index, index + 1));
  }

  return products.map((product, index) => {
    const categoryEfficiencyRank = ranks.get(index) ?? null;
    const scoring = computeProductSelectionScore({
      recentMonthSettlementWan: metric(product, 'recentMonthSettlementWan'),
      recentWeekSettlementWan: metric(product, 'recentWeekSettlementWan'),
      categorySettlementWan: metric(product, 'categorySettlementWan'),
      totalPlayCountK: metric(product, 'totalPlayCountK'),
      categoryEfficiencyRank,
      categoryTopN,
    });
    const rawMetadata = product.metadata ?? {};
    const priorMissing = Array.isArray(rawMetadata.missingFields) ? rawMetadata.missingFields.map(String) : [];
    const missingFields = [...new Set([...priorMissing.filter((field) => !['recentMonthSettlementWan', 'recentWeekSettlementWan', 'categorySettlementWan', 'totalPlayCountK', 'categoryEfficiencyRank'].includes(field)), ...scoring.missingFields])];
    return {
      ...product,
      score: scoring.total,
      metrics: {
        ...product.metrics,
        categorySettlementPerThousandPlays: scoring.categorySettlementPerThousandPlays,
        categoryEfficiencyRank: scoring.categoryEfficiencyRank,
        score: scoring.total,
      },
      metadata: {
        ...rawMetadata,
        scoring,
        missingFields,
        dataQuality: missingFields.length ? 'partial' : 'complete',
      },
    };
  });
}

export function applyProductSelectionScore(product: ProductSelectionProduct, input: ProductSelectionScoreInput): ProductSelectionProduct {
  const scoring = computeProductSelectionScore(input);
  return {
    ...product,
    score: scoring.total,
    metrics: {
      ...product.metrics,
      categorySettlementPerThousandPlays: scoring.categorySettlementPerThousandPlays,
      categoryEfficiencyRank: scoring.categoryEfficiencyRank,
      score: scoring.total,
    },
    metadata: {
      ...product.metadata,
      scoring,
      ...(scoring.missingFields.length > 0 ? { missingFields: scoring.missingFields, dataQuality: 'partial' } : { dataQuality: 'complete' }),
    },
  };
}
