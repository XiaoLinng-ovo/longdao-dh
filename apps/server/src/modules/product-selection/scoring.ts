import type { ProductSelectionProduct } from './types.js';

export type ProductSelectionScoreInput = {
  recentMonthSettlementWan?: number | null;
  recentWeekSettlementWan?: number | null;
  categorySettlementWan?: number | null;
  totalPlayCountK?: number | null;
  categoryRank?: number | null;
  categoryTopN?: number;
};

export type ProductSelectionScoreBreakdown = {
  recentMonthSettlementScore: number | null;
  recentWeekShareScore: number | null;
  categoryEfficiencyScore: number | null;
  total: number | null;
  missingFields: string[];
};

const finitePositive = (value: number | null | undefined): number | null => {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return value >= 0 ? value : null;
};

export function computeProductSelectionScore(input: ProductSelectionScoreInput): ProductSelectionScoreBreakdown {
  const month = finitePositive(input.recentMonthSettlementWan);
  const week = finitePositive(input.recentWeekSettlementWan);
  const categorySettlement = finitePositive(input.categorySettlementWan);
  const playCount = finitePositive(input.totalPlayCountK);
  const rank = input.categoryRank !== null && input.categoryRank !== undefined && Number.isFinite(input.categoryRank)
    ? Math.floor(input.categoryRank)
    : null;
  const topN = Math.max(1, Math.floor(input.categoryTopN ?? 10));
  const missingFields: string[] = [];

  let monthScore: number | null = null;
  if (month === null) missingFields.push('recentMonthSettlementWan');
  else monthScore = Math.min(100, month < 150 ? 0 : 50 + Math.floor((month - 150) / 50) * 5);

  let weekShareScore: number | null = null;
  if (month === null || week === null || month === 0) {
    if (week === null) missingFields.push('recentWeekSettlementWan');
    if (month === null) missingFields.push('recentMonthSettlementWan');
  } else {
    const share = week / month;
    weekShareScore = Math.min(100, share < 0.25 ? 0 : 50 + Math.floor((share - 0.25) / 0.03) * 10);
  }

  let efficiencyScore: number | null = null;
  if (categorySettlement === null) missingFields.push('categorySettlementWan');
  if (playCount === null || playCount === 0) missingFields.push('totalPlayCountK');
  if (rank === null || rank < 1 || rank > topN) missingFields.push('categoryRank');
  if (categorySettlement !== null && playCount !== null && playCount > 0 && rank !== null && rank >= 1 && rank <= topN) {
    efficiencyScore = Math.max(0, Math.min(100, (topN + 1 - rank) * 10));
  }

  const total = monthScore === null || weekShareScore === null || efficiencyScore === null
    ? null
    : Number((monthScore * 0.3 + weekShareScore * 0.3 + efficiencyScore * 0.4).toFixed(2));

  return {
    recentMonthSettlementScore: monthScore,
    recentWeekShareScore: weekShareScore,
    categoryEfficiencyScore: efficiencyScore,
    total,
    missingFields: [...new Set(missingFields)],
  };
}

export function applyProductSelectionScore(product: ProductSelectionProduct, input: ProductSelectionScoreInput): ProductSelectionProduct {
  const scoring = computeProductSelectionScore(input);
  return {
    ...product,
    score: scoring.total,
    metadata: {
      ...product.metadata,
      scoring,
      ...(scoring.missingFields.length > 0 ? { missingFields: scoring.missingFields, dataQuality: 'partial' } : { dataQuality: 'complete' }),
    },
  };
}
