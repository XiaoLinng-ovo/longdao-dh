import { createHash } from 'node:crypto';
import { normalizeProductScoreInputs, productScoreIndustry, productScoreMetric, scoreProductSelectionPool } from './scoring.js';
import type { ProductSelectionProduct } from './types.js';
import type { ProductSelectionScoreBreakdown } from './scoring.js';

// Bump this version whenever the scoring formula or ranking baseline changes.
export const PRODUCT_SCORE_VERSION = 'industry-v1';
export const PRODUCT_SCORE_SETTINGS_SECTION = 'product-selection-scores';
const inputKeys = ['recentMonthSettlementWan', 'recentWeekSettlementWan', 'recentWeekShare', 'categorySettlementWan', 'totalPlayCountK'];
type StoredScore = Pick<ProductSelectionProduct, 'score'> & {
  scoring: ProductSelectionScoreBreakdown;
  missingFields: unknown;
  dataQuality: unknown;
};
type IndustrySnapshot = { fingerprint: string; updatedAt: string; scores: Record<string, StoredScore> };
export type ProductScoreSnapshot = { version: string; industries: Record<string, IndustrySnapshot> };

// JSONB does not preserve object key order. Hash canonical objects across DB roundtrips.
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
    }
    return item;
  });
}

/** Snapshot inputs exclude display period, filters, pagination and materialization timestamps. */
export function snapshotProductScores(
  products: ProductSelectionProduct[],
  previous?: ProductScoreSnapshot,
  options: { now?: () => string; version?: string } = {},
) {
  const version = options.version ?? PRODUCT_SCORE_VERSION;
  const normalized = products.map(normalizeProductScoreInputs);
  const groups = new Map<string, ProductSelectionProduct[]>();
  for (const product of normalized) {
    const industry = productScoreIndustry(product);
    const members = groups.get(industry) ?? [];
    members.push(product);
    groups.set(industry, members);
  }
  const industries: Record<string, IndustrySnapshot> = {};
  const scoredById = new Map<string, ProductSelectionProduct>();
  let changed = previous?.version !== version;
  for (const [industry, members] of groups) {
    const inputs = [...members].sort((a, b) => a.id.localeCompare(b.id)).map((product) => {
      const raw = product.metadata.rawCollection as Record<string, unknown> | undefined;
      return { id: product.id, values: inputKeys.map((key) => productScoreMetric(product, key)),
        collectionFormat: product.metadata.collectionFormat ?? null,
        rawCsv: raw?.rawCsv ?? null, periodMetrics: raw?.periodMetrics ?? null,
        estimatedFields: product.metadata.estimatedFields ?? [] };
    });
    const fingerprint = createHash('sha256').update(canonicalJson({ version, industry, inputs })).digest('hex');
    const saved = previous?.version === version ? previous.industries?.[industry] : undefined;
    let snapshot = saved;
    if (!saved || saved.fingerprint !== fingerprint || !saved.updatedAt || members.some((product) => !saved.scores?.[product.id])) {
      changed = true;
      const scores: Record<string, StoredScore> = {};
      for (const product of scoreProductSelectionPool(members)) {
        scores[product.id] = { score: product.score, scoring: product.metadata.scoring as ProductSelectionScoreBreakdown,
          missingFields: product.metadata.missingFields, dataQuality: product.metadata.dataQuality };
      }
      snapshot = { fingerprint, updatedAt: (options.now ?? (() => new Date().toISOString()))(), scores };
    }
    industries[industry] = snapshot!;
    for (const product of members) {
      const score = snapshot!.scores[product.id];
      const scoring = score.scoring;
      scoredById.set(product.id, { ...product, score: score.score,
        metrics: { ...product.metrics, score: score.score, categoryEfficiencyRank: scoring.categoryEfficiencyRank,
          categorySettlementPerThousandPlays: scoring.categorySettlementPerThousandPlays },
        metadata: { ...product.metadata, scoring, missingFields: score.missingFields, dataQuality: score.dataQuality,
          scoringUpdatedAt: snapshot!.updatedAt,
          scoringVersion: version, scoringScope: 'industry', scoringIndustry: industry } });
    }
  }
  if (Object.keys(previous?.industries ?? {}).length !== groups.size) changed = true;
  return { products: normalized.map((product) => scoredById.get(product.id)!),
    snapshot: { version, industries } satisfies ProductScoreSnapshot, changed };
}
