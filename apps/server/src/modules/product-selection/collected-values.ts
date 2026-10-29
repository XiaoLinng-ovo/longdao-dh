import { parseCollectedNumber } from './creator-importer.js';

export function collectedBounds(value: unknown): { low: number; high: number | null; exact: boolean } | null {
  const parsed = parseCollectedNumber(value);
  if (parsed.lowerBound !== null) return { low: parsed.lowerBound, high: parsed.exact, exact: parsed.exact !== null };
  const parts = String(value ?? '').replace(/[%,，\s]/gu, '').split(/[-~～–—至]/u);
  if (parts.length !== 2) return null;
  const unit = parts[1].match(/[千万亿]$/u)?.[0];
  const left = unit && !/[千万亿]$/u.test(parts[0]) ? parts[0] + unit : parts[0];
  const low = parseCollectedNumber(left).exact;
  const high = parseCollectedNumber(parts[1]).exact;
  return low !== null && high !== null && low <= high ? { low, high, exact: low === high } : null;
}

export function csvProductValues(raw: Record<string, unknown>) {
  const month = parseCollectedNumber(raw['近月结算金额']).exact;
  const settlement = parseCollectedNumber(raw['总结算金额']).exact;
  const commission = parseCollectedNumber(raw['佣金率']).exact;
  const category = collectedBounds(raw['类目结算金额']);
  const plays = parseCollectedNumber(raw['总播放量']).exact;
  const share = parseCollectedNumber(raw['近周占比']).exact;
  return {
    recentMonthSettlementWan: month === null ? null : month / 10_000,
    recentWeekShare: share !== null && share <= 1 ? share : null,
    categorySettlementWan: category === null ? null : category.low / 10_000,
    totalPlayCountK: plays === null ? null : plays / 1_000,
    settlement,
    commissionRate: commission,
    // This is the collected CSV's estimate, not platform-reported transaction GMV.
    gmv: settlement !== null && commission !== null && commission > 0 ? Number((settlement / (commission / 100)).toFixed(2)) : null,
    salesCount: parseCollectedNumber(raw['销量']).exact,
    estimatedFields: category && !category.exact ? ['categorySettlementWan'] : [],
  };
}
