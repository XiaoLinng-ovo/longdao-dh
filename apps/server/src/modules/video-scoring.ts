import { collectedBounds } from './product-selection/collected-values.js';
import { computeShortVideoScore } from './product-selection/scoring.js';

type Material = { id: string; productId?: string | null; views?: number; conversionRate?: number | string; metadata?: unknown; createdAt?: string | Date };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function scoreVideoMaterial<T extends Material>(video: T, now = new Date()) {
  const metadata = record(video.metadata);
  const raw = record(metadata.rawCsv);
  const settlement = collectedBounds(metadata.settlementAmountRaw ?? raw['本品结算金额'] ?? metadata.videoSettlementYuan);
  const followers = collectedBounds(metadata.creatorFollowers ?? raw['达人粉丝数']);
  const scoring = computeShortVideoScore({
    creatorFollowers: followers?.exact ? followers.low : null,
    videoSettlementYuan: settlement?.low ?? null,
    totalPlayCountK: Number(video.views) > 0 ? Number(video.views) / 1_000 : null,
  });
  const estimated = Boolean(settlement && !settlement.exact);
  const conversion = collectedBounds(metadata.conversionRateRaw ?? raw['下单转化率'] ?? video.conversionRate);
  const validConversion = conversion && conversion.low <= 100 && conversion.high !== null && conversion.high <= 100 ? conversion : null;
  const published = Date.parse(String(metadata.publishedAt ?? video.createdAt ?? ''));
  const failures = [
    ...(Number(video.views) >= 100_000 ? [] : ['viewsBelow100000']),
    ...(Number.isFinite(published) && published <= now.getTime() && published >= now.getTime() - 30 * 86_400_000 ? [] : ['outsideRecent30Days']),
    ...(metadata.isMerchantAccount === true ? ['merchantAccount'] : []),
    ...(!validConversion ? ['invalidOrMissingConversionRate'] : []),
  ];
  const pending = [
    ...(typeof metadata.isMerchantAccount !== 'boolean' ? ['merchantAccountType'] : []),
    ...(validConversion && !validConversion.exact ? ['conversionRateInterval'] : []),
    ...scoring.missingFields,
  ];
  return { ...video, score: scoring.total,
    metadata: { ...metadata, score: scoring.total,
      scoring: { ...scoring, estimatedFields: estimated ? ['videoSettlementYuan'] : [],
        settlementCalculationMode: estimated ? 'lower_bound' : undefined },
      conversionBounds: validConversion,
      selectionRule: { failures, pending, status: failures.length ? 'ineligible' : pending.length ? 'unverified' : 'eligible' },
    } };
}

export function compareVideoMaterials(a: Material & { score?: number | null }, b: Material & { score?: number | null }, sort = 'rank') {
  const av = scoreVideoMaterial(a);
  const bv = scoreVideoMaterial(b);
  const left = sort === 'views' ? Number(a.views) : sort === 'conversion' ? av.metadata.conversionBounds?.low ?? null : av.score;
  const right = sort === 'views' ? Number(b.views) : sort === 'conversion' ? bv.metadata.conversionBounds?.low ?? null : bv.score;
  if (left !== null && right !== null && left !== right) return right - left;
  if (left === null && right !== null) return 1;
  if (left !== null && right === null) return -1;
  return a.id.localeCompare(b.id);
}

/** Top-five ranks are only definitive for verified non-merchant accounts with exact conversion rates. */
export function scoreVideoPool<T extends Material>(videos: T[], now = new Date()) {
  const scored = videos.map((video) => scoreVideoMaterial(video, now));
  const groups = new Map<string, typeof scored>();
  for (const video of scored) {
    const key = video.productId ?? '';
    const group = groups.get(key) ?? [];
    group.push(video);
    groups.set(key, group);
  }
  return scored.map((video) => {
    const group = groups.get(video.productId ?? '')!;
    const candidates = group.filter((item) => item.metadata.selectionRule.failures.length === 0);
    const rankVerified = candidates.length > 0 && candidates.every((item) => item.metadata.conversionBounds?.exact && record(item.metadata).isMerchantAccount === false);
    const eligible = candidates.filter((item) => record(item.metadata).isMerchantAccount === false)
      .sort((a, b) => compareVideoMaterials(a, b, 'conversion'));
    const index = eligible.findIndex((item) => item.id === video.id);
    const rank = rankVerified && index >= 0 ? index + 1 : null;
    const pending = [...video.metadata.selectionRule.pending, ...(rankVerified ? [] : ['conversionTop5Unverified'])];
    return { ...video, metadata: { ...video.metadata, selectionRule: { ...video.metadata.selectionRule,
      conversionRank: rank, conversionRankScore: rank !== null && rank <= 5 ? 110 - rank * 10 : null,
      topFiveQualified: rank !== null && rank <= 5,
      pending,
      status: video.metadata.selectionRule.failures.length ? 'ineligible' : pending.length ? 'unverified' : 'eligible',
    } } };
  });
}
