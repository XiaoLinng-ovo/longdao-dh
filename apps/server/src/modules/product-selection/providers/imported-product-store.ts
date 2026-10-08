import { query } from '../../../infrastructure/postgres.js';
import { computeShortVideoScore, scoreProductSelectionPool } from '../scoring.js';
import type {
  ProductSelectionCategory,
  ProductSelectionCategoryLevel,
  ProductSelectionFilterOption,
  ProductSelectionFilterOptions,
  ProductSelectionFilters,
  ProductSelectionProduct,
  ProductSelectionSearchResult,
} from '../types.js';

type JsonObject = Record<string, unknown>;
type ImportedRow = {
  id: string;
  externalId: string | null;
  title: string;
  categoryPath: string[];
  metadata: JsonObject;
  metrics: JsonObject;
};

const now = () => new Date().toISOString();
const isObject = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asObject = (value: unknown): JsonObject => isObject(value) ? value : {};
const asString = (value: unknown, fallback = '') => value === undefined || value === null ? fallback : String(value).trim();
const asNumber = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim().replace(/[%￥¥,，]/g, '');
  const compact = text.match(/^(\d+(?:\.\d+)?)\s*(千|万|亿)$/);
  const multiplier = compact?.[2] === '千' ? 1_000 : compact?.[2] === '万' ? 10_000 : compact?.[2] === '亿' ? 100_000_000 : 1;
  const parsed = compact ? Number(compact[1]) * multiplier : Number(text);
  return Number.isFinite(parsed) ? parsed : null;
};
const first = (...values: unknown[]) => values.find((value) => value !== undefined && value !== null && String(value).trim() !== '');

function videoIdentity(video: JsonObject, index: number): string {
  const explicit = asString(first(video.videoId, video.id, video.videoUrl, video.url));
  if (explicit) return explicit.toLowerCase();
  const title = asString(video.videoTitle);
  const publishedAt = asString(video.publishedAt);
  return title || publishedAt ? `${title.toLowerCase()}\u0000${publishedAt}` : `unknown-${index}`;
}

type PlayCountSummary = {
  /** Exact total, in thousands; null when source values are lower bounds or the list is incomplete. */
  exactK: number | null;
  /** Sum of known observed values, in thousands. May only be a lower bound. */
  observedK: number | null;
  isLowerBound: boolean;
  observedVideoCount: number;
};

function observedPlayValue(video: JsonObject): { count: number | null; isLowerBound: boolean } {
  const raw = first(video.playCountRaw, video.totalPlayCountRaw);
  if (raw !== undefined && raw !== null) {
    const text = asString(raw).replace(/\s*次$/u, '').trim();
    const isLowerBound = /(?:\+|以上|起|超过|大于)$/u.test(text);
    const normalized = text.replace(/(?:\+|以上|起|超过|大于)$/u, '').trim();
    const range = normalized.match(/^([\d,.]+\s*(?:千|万|亿)?)\s*[-–—至]\s*[\d,.]+\s*(?:千|万|亿)?$/u);
    const count = asNumber(range?.[1] ?? normalized);
    if (count !== null && count >= 0) return { count, isLowerBound: isLowerBound || Boolean(range) };
    return { count: null, isLowerBound: false };
  }
  const count = asNumber(first(video.playCount, video.totalPlayCount));
  if (count === null || count < 0) return { count: null, isLowerBound: false };
  // A normalized number cannot erase a `+` / range qualifier in the original display.
  return { count, isLowerBound: raw !== undefined && raw !== null && /(?:\+|以上|起|[-–—至])/u.test(asString(raw)) };
}

function summarizeTotalPlayCountK(
  explicitTotalPlayCountK: unknown,
  videos: JsonObject[],
  declaredVideoCount: unknown,
  primaryVideo: JsonObject = {},
): PlayCountSummary {
  const explicit = asNumber(explicitTotalPlayCountK);
  if (explicit !== null && explicit >= 0) {
    return { exactK: explicit, observedK: explicit, isLowerBound: false, observedVideoCount: videos.length || (Object.keys(primaryVideo).length ? 1 : 0) };
  }
  const candidates = videos.length ? videos : (Object.keys(primaryVideo).length ? [primaryVideo] : []);
  if (!candidates.length) return { exactK: null, observedK: null, isLowerBound: false, observedVideoCount: 0 };
  const unique = new Map<string, JsonObject>();
  candidates.forEach((video, index) => {
    const key = videoIdentity(video, index);
    if (!unique.has(key)) unique.set(key, video);
  });
  const declared = asNumber(declaredVideoCount);
  const incomplete = declared !== null && declared > unique.size;
  let total = 0;
  let knownCount = 0;
  let allExact = true;
  for (const video of unique.values()) {
    const plays = observedPlayValue(video);
    if (plays.count === null) {
      allExact = false;
      continue;
    }
    total += plays.count;
    knownCount += 1;
    if (plays.isLowerBound) allExact = false;
  }
  const observedK = knownCount > 0 ? total / 1_000 : null;
  const isLowerBound = observedK !== null && (!allExact || incomplete || knownCount !== unique.size);
  return {
    exactK: observedK !== null && !isLowerBound ? observedK : null,
    observedK,
    isLowerBound,
    observedVideoCount: unique.size,
  };
}

/** Prefer an explicit exact total; otherwise sum only a complete, exact appearance list. */
export function deriveTotalPlayCountK(
  explicitTotalPlayCountK: unknown,
  videos: JsonObject[],
  declaredVideoCount: unknown,
  primaryVideo: JsonObject = {},
): number | null {
  return summarizeTotalPlayCountK(explicitTotalPlayCountK, videos, declaredVideoCount, primaryVideo).exactK;
}

export function deriveObservedTotalPlayCountK(
  videos: JsonObject[],
  declaredVideoCount: unknown,
  primaryVideo: JsonObject = {},
): PlayCountSummary {
  return summarizeTotalPlayCountK(null, videos, declaredVideoCount, primaryVideo);
}

/** Infer creator count only when each collected appearance has a known identity. */
export function deriveCreatorCount(
  explicitCreatorCount: unknown,
  videos: JsonObject[],
  declaredVideoCount: unknown,
  primaryCreator: JsonObject = {},
): number | null {
  const explicit = asNumber(explicitCreatorCount);
  if (explicit !== null && explicit >= 0) return explicit;
  const candidates = videos.length ? videos : (Object.keys(primaryCreator).length ? [primaryCreator] : []);
  if (!candidates.length) return null;
  const declared = asNumber(declaredVideoCount);
  if (declared !== null && declared > videos.length) return null;
  const creators = new Set<string>();
  for (const entry of candidates) {
    const identity = asString(first(entry.creatorId, entry.authorId, entry.profileUrl, entry.authorName, entry.creatorName, entry.name));
    if (!identity) return null;
    creators.add(identity.toLowerCase());
  }
  return creators.size;
}

/**
 * 豆包浏览器采集文件导入后的只读商品存储。
 *
 * 这些数据已经由 importer 写入 commerce.products / product_metrics，
 * 因此商品列表优先从这里读取；只有没有导入数据时才允许调用实时豆包接口。
 */
export async function loadImportedProductRows(workspaceId: string): Promise<ImportedRow[]> {
  const result = await query<{
    id: string;
    externalId: string | null;
    title: string;
    categoryPath: string[];
    metadata: unknown;
    metrics: unknown;
  }>(
    `SELECT p.id,
            p.external_id AS "externalId",
            p.title,
            p.category_path AS "categoryPath",
            p.metadata,
            COALESCE(pm.metrics, '{}'::jsonb) AS metrics
       FROM commerce.products p
       LEFT JOIN LATERAL (
         SELECT metrics
           FROM commerce.product_metrics
          WHERE product_id = p.id
            AND workspace_id = p.workspace_id
          ORDER BY period_end DESC, period_start DESC
          LIMIT 1
       ) pm ON true
      WHERE p.workspace_id = $1
        AND p.external_platform = 'doubao_search'
        AND p.metadata->>'importedFrom' = 'final_products.json'
        AND p.status = 'active'
      ORDER BY COALESCE((p.metadata->>'rank')::int, 2147483647), p.created_at, p.id`,
    [workspaceId],
  );
  return (result?.rows ?? []).map((row) => ({
    id: row.id,
    externalId: row.externalId,
    title: row.title,
    categoryPath: Array.isArray(row.categoryPath) ? row.categoryPath.map(String) : [],
    metadata: asObject(row.metadata),
    metrics: asObject(row.metrics),
  }));
}

function rawCollection(row: ImportedRow): JsonObject {
  return asObject(row.metadata.rawCollection);
}

function rangeBounds(value: unknown): { low: number; high: number } | null {
  if (Array.isArray(value) && value.length >= 2) {
    const low = asNumber(value[0]);
    const high = asNumber(value[1]);
    return low === null || high === null ? null : { low, high };
  }
  const number = asNumber(value);
  return number === null ? null : { low: number, high: number };
}

function matchesGmvRange(row: ImportedRow, range?: string): boolean {
  if (!range || range.startsWith('全部')) return true;
  const bounds = rangeBounds(rawCollection(row).totalSalesAmount);
  if (!bounds) return false;
  if (range === '0-50K') return bounds.low <= 50_000;
  if (range === '50-200K') return bounds.high >= 50_000 && bounds.low <= 200_000;
  if (range === '200-500K') return bounds.high >= 200_000 && bounds.low <= 500_000;
  if (range === '500K以上') return bounds.high >= 500_000;
  return true;
}

function matchesCategory(row: ImportedRow, input: ProductSelectionFilters): boolean {
  if (input.industry && row.categoryPath[0] !== input.industry) return false;
  const path = (input.categoryPath ?? []).filter(Boolean);
  return path.every((value, index) => row.categoryPath[index] === value);
}

function toProduct(row: ImportedRow, workspaceId: string): ProductSelectionProduct {
  const raw = rawCollection(row);
  const source = asObject(raw.source);
  const rawDataQuality = asObject(raw.dataQuality);
  const video = asObject(raw.video);
  const creator = asObject(raw.creator);
  const appearances = asObject(raw.videoAppearances);
  const appearanceVideos = Array.isArray(appearances.videos) ? appearances.videos.map(asObject) : [];
  const metadata = row.metadata;
  const category = row.categoryPath[0] ?? asString(raw.category, '未分类');
  const rank = asNumber(first(metadata.rank, raw.categoryRank, raw.rank));
  const rawPrice = first(metadata.price, raw.price);
  const rawSales = first(metadata.sales, raw.salesCount);
  const rawConversion = first(metadata.conversionRate, raw.conversionRate);
  const rawVideoTitle = first(video.videoTitle, raw.title);
  const collectedAt = asString(first(source.collectedAt, metadata.importedAt)) || null;
  const recentMonthSettlementWan = asNumber(first(row.metrics.recentMonthSettlementWan, metadata.recentMonthSettlementWan, raw.recentMonthSettlementWan));
  const recentWeekSettlementWan = asNumber(first(row.metrics.recentWeekSettlementWan, metadata.recentWeekSettlementWan, raw.recentWeekSettlementWan));
  const categorySettlementWan = asNumber(first(row.metrics.categorySettlementWan, metadata.categorySettlementWan, raw.categorySettlementWan));
  const explicitPlayCountK = raw.totalPlayCountK;
  const totalPlayCountK = deriveTotalPlayCountK(explicitPlayCountK, appearanceVideos, appearances.count, video);
  // Only the imported source's own creatorCount is an exact platform total. A prior
  // materialization may contain our derived count, so never promote that value to source data.
  const explicitCreatorCount = first(raw.creatorCount, raw.creatorCountRaw);
  const creatorCount = deriveCreatorCount(explicitCreatorCount, appearanceVideos, appearances.count, creator);
  const collectedCreatorCount = deriveCreatorCount(null, appearanceVideos, null, creator);
  const creatorFollowers = asNumber(first(creator.followers, creator.followersCount, creator.followersRaw));
  const videoSettlementYuan = asNumber(first(video.videoSettlementYuan, video.settlementAmountYuan));
  const primaryVideoPlaySummary = observedPlayValue(video).isLowerBound
    ? { exactK: null }
    : summarizeTotalPlayCountK(video.totalPlayCountK, [], null, video);
  const primaryVideoPlayCountK = primaryVideoPlaySummary.exactK;
  const observedPlaySummary = deriveObservedTotalPlayCountK(appearanceVideos, appearances.count, video);
  const shortVideoScoring = computeShortVideoScore({
    creatorFollowers,
    videoSettlementYuan,
    totalPlayCountK: primaryVideoPlayCountK,
  });
  const videoMissingFields = [...new Set([
    ...(Array.isArray(rawDataQuality.missingFields) ? rawDataQuality.missingFields.map(String) : []),
    ...shortVideoScoring.missingFields,
  ])];
  return {
    // The materialization layer treats `id` as the upstream external ID and
    // returns the database UUID to the UI after the upsert. Reuse the imported
    // external ID so loading a page never creates a second product row.
    id: row.externalId ?? row.id,
    workspaceId,
    title: row.title,
    categoryPath: row.categoryPath.length ? row.categoryPath : [category],
    categoryIds: Array.isArray(metadata.categoryIds) ? metadata.categoryIds.map(String) : [],
    industry: category,
    price: asNumber(rawPrice),
    gmv: null,
    sales: asNumber(rawSales),
    commissionRate: asNumber(first(row.metrics.commissionRate, metadata.commissionRate, raw.commissionRate)),
    settlement: asNumber(first(row.metrics.settlement, metadata.settlement, raw.settlement)),
    conversionRate: asNumber(rawConversion),
    growth: asNumber(first(row.metrics.growth, metadata.growth, raw.growth)),
    roi: null,
    score: null,
    imageUrl: asString(first(metadata.imageUrl, raw.imageUrl)) || null,
    source: 'doubao_search',
    rank,
    tags: Array.isArray(metadata.tags) ? metadata.tags.map(String) : [category, '豆包采集'],
    metrics: {
      ...row.metrics,
      totalSalesAmount: null,
      salesCount: asNumber(rawSales),
      conversionRate: asNumber(rawConversion),
      categoryRank: rank,
      creatorCount,
      collectedCreatorCount,
      recentMonthSettlementWan,
      recentWeekSettlementWan,
      categorySettlementWan,
      totalPlayCountK,
      observedPlayCountK: observedPlaySummary.observedK,
      observedVideoCount: observedPlaySummary.observedVideoCount,
    },
    metadata: {
      ...metadata,
      externalId: row.externalId,
      source: 'doubao_search',
      sourceUrl: asString(first(metadata.productUrl, raw.productUrl)) || null,
      collectedAt,
      originalSourcePlatform: '巨量百应',
      collectionMode: '豆包浏览器采集',
      brand: first(metadata.brand, raw.brand) ?? null,
      priceRaw: first(metadata.priceRaw, raw.priceRaw) ?? null,
      totalSalesAmountRaw: first(metadata.totalSalesAmountRaw, raw.totalSalesAmountRaw) ?? null,
      totalSalesAmount: raw.totalSalesAmount ?? null,
      shortVideoSalesAmountRaw: raw.shortVideoSalesAmountRaw ?? null,
      shortVideoSalesAmount: raw.shortVideoSalesAmount ?? null,
      salesCountRaw: first(metadata.salesCountRaw, raw.salesCountRaw) ?? null,
      conversionRateRaw: first(metadata.conversionRateRaw, raw.conversionRateRaw) ?? null,
      creatorCountRaw: raw.creatorCountRaw ?? null,
      creatorCount,
      collectedCreatorCount,
      creatorCountDerivedFromVideoAppearances: explicitCreatorCount === undefined && collectedCreatorCount !== null,
      shortVideoAveragePriceRaw: raw.shortVideoAveragePriceRaw ?? null,
      shortVideoAveragePrice: raw.shortVideoAveragePrice ?? null,
      shortVideo30dSalesShareRaw: raw.shortVideo30dSalesShareRaw ?? null,
      shortVideo30dSalesShare: raw.shortVideo30dSalesShare ?? null,
      shortVideoSalesTrend: raw.shortVideoSalesTrend ?? null,
      video: raw.video ?? null,
      creator: { ...creator, followers: creatorFollowers },
      videoTitle: rawVideoTitle ?? null,
      creatorName: first(creator.name, creator.authorName) ?? null,
      recentMonthSettlementWan,
      recentWeekSettlementWan,
      categorySettlementWan,
      totalPlayCountK,
      observedPlayCountK: observedPlaySummary.observedK,
      observedVideoCount: observedPlaySummary.observedVideoCount,
      playCountIsLowerBound: observedPlaySummary.isLowerBound,
      videoScoring: shortVideoScoring,
      videoScoringMissingFields: videoMissingFields,
      dataQuality: metadata.dataQuality ?? rawDataQuality.collectionStatus ?? 'partial',
    },
  };
}
function sortRows(rows: ImportedRow[], leaderboard?: string): ImportedRow[] {
  const value = (row: ImportedRow): number | null => {
    const raw = rawCollection(row);
    if (leaderboard === 'sales') return asNumber(first(row.metrics.salesCount, raw.salesCount, raw.sales));
    if (leaderboard === 'gmv') {
      const bounds = rangeBounds(raw.totalSalesAmount);
      return bounds?.high ?? null;
    }
    if (leaderboard === 'settlement') {
      return asNumber(first(row.metrics.settlement, row.metadata.settlement, raw.settlement,
        row.metrics.recentMonthSettlementWan, row.metadata.recentMonthSettlementWan, raw.recentMonthSettlementWan));
    }
    if (leaderboard === 'growth') return asNumber(first(row.metrics.growth, row.metadata.growth, raw.growth));
    return asNumber(first(row.metadata.rank, raw.categoryRank, raw.rank));
  };
  return [...rows].sort((a, b) => {
    const av = value(a); const bv = value(b);
    if (av === null && bv === null) return a.id.localeCompare(b.id);
    if (av === null) return 1;
    if (bv === null) return -1;
    // All metric leaderboards sort highest first; source rank is only the rank-board fallback.
    return av === bv ? a.id.localeCompare(b.id) : bv - av;
  });
}

export async function searchImportedProducts(input: ProductSelectionFilters): Promise<ProductSelectionSearchResult | null> {
  const rows = await loadImportedProductRows(input.workspaceId);
  if (!rows.length) return null;
  // Compute scores across the full imported pool so keyword/category filters and paging do not
  // silently change a product's category-efficiency rank.
  const scored = scoreProductSelectionPool(rows.map((row) => toProduct(row, input.workspaceId)));
  const keyword = input.keyword?.trim().toLowerCase();
  const filteredRows = rows.filter((row) => {
    if (!matchesCategory(row, input) || !matchesGmvRange(row, input.gmvRange)) return false;
    if (!keyword) return true;
    const raw = rawCollection(row);
    const video = asObject(raw.video);
    const creator = asObject(raw.creator);
    return [row.title, raw.brand, video.videoTitle, creator.name, ...row.categoryPath]
      .map((value) => asString(value).toLowerCase()).some((value) => value.includes(keyword));
  });
  const visibleIds = new Set(filteredRows.map((row) => row.externalId ?? row.id));
  const visibleProducts = scored.filter((product) => visibleIds.has(product.id));
  let sorted: ProductSelectionProduct[];
  if (input.leaderboard === 'rank') {
    sorted = [...visibleProducts].sort((a, b) => {
      const av = a.score; const bv = b.score;
      if (av !== null && bv !== null && av !== bv) return bv - av;
      if (av !== null && bv === null) return -1;
      if (av === null && bv !== null) return 1;
      const rankA = a.rank; const rankB = b.rank;
      if (rankA === null && rankB === null) return a.id.localeCompare(b.id);
      if (rankA === null) return 1;
      if (rankB === null) return -1;
      return rankA - rankB;
    });
  } else {
    const rowsByMetric = sortRows(filteredRows, input.leaderboard);
    const order = new Map(rowsByMetric.map((row, index) => [row.externalId ?? row.id, index]));
    sorted = [...visibleProducts].sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  }
  const start = Math.max(0, (input.page - 1) * input.pageSize);
  const items = sorted.slice(start, start + input.pageSize);
  const syncedAt = rows.reduce((latest, row) => {
    const value = asString(row.metadata.importedAt);
    return value > latest ? value : latest;
  }, '');
  const totalPages = sorted.length ? Math.ceil(sorted.length / input.pageSize) : 0;
  return {
    items,
    total: sorted.length,
    page: input.page,
    pageSize: input.pageSize,
    source: 'doubao_search',
    fallback: false,
    syncedAt: syncedAt || now(),
    pageInfo: { page: input.page, pageSize: input.pageSize, totalPages, hasNextPage: input.page < totalPages, hasPreviousPage: input.page > 1 },
  };
}

const categoryLevels: ProductSelectionCategoryLevel[] = ['industry', 'category', 'subcategory', 'leaf'];

type ImportedCategoryNode = ProductSelectionCategory & { children: ImportedCategoryNode[] };

function categoryNodeId(path: string[], index: number): string {
  if (index === 0) return `imported-industry:${path[0]}`;
  return `imported-${categoryLevels[index]}:${path.join(' / ')}`;
}

function importedTaxonomy(rows: ImportedRow[]): {
  tree: ProductSelectionCategory[];
  options: Record<ProductSelectionCategoryLevel, ProductSelectionFilterOption[]>;
} {
  const nodes = new Map<string, ImportedCategoryNode>();
  const roots: ImportedCategoryNode[] = [];
  for (const row of rows) {
    const path = row.categoryPath.filter(Boolean).slice(0, categoryLevels.length);
    for (let index = 0; index < path.length; index += 1) {
      const currentPath = path.slice(0, index + 1);
      const id = categoryNodeId(currentPath, index);
      const parentId = index === 0 ? null : categoryNodeId(currentPath, index - 1);
      let node = nodes.get(id);
      if (!node) {
        node = {
          id,
          name: path[index],
          parentId,
          level: categoryLevels[index],
          sortOrder: nodes.size,
          productCount: 0,
          children: [],
        };
        nodes.set(id, node);
        if (index === 0) roots.push(node);
        else nodes.get(parentId as string)?.children.push(node);
      }
      node.productCount += 1;
    }
  }
  const options = Object.fromEntries(categoryLevels.map((level) => [
    level,
    [...nodes.values()]
      .filter((node) => node.level === level)
      .map(({ children: _children, ...node }) => ({
        id: node.id,
        value: node.name,
        label: node.name,
        count: node.productCount,
        parentId: node.parentId,
        level: node.level,
      })),
  ])) as Record<ProductSelectionCategoryLevel, ProductSelectionFilterOption[]>;
  const stripChildren = (node: ImportedCategoryNode): ProductSelectionCategory => ({
    id: node.id,
    name: node.name,
    parentId: node.parentId,
    level: node.level,
    sortOrder: node.sortOrder,
    productCount: node.productCount,
    ...(node.children.length ? { children: node.children.map(stripChildren) } : {}),
  });
  return { tree: roots.map(stripChildren), options };
}

export async function importedCategories(workspaceId: string): Promise<ProductSelectionCategory[] | null> {
  const rows = await loadImportedProductRows(workspaceId);
  if (!rows.length) return null;
  return importedTaxonomy(rows).tree;
}

export async function importedFilterOptions(workspaceId: string): Promise<ProductSelectionFilterOptions | null> {
  const rows = await loadImportedProductRows(workspaceId);
  if (!rows.length) return null;
  const taxonomy = importedTaxonomy(rows);
  const industries = taxonomy.options.industry;
  const count = rows.length;
  const option = (value: string, label = value): ProductSelectionFilterOption => ({ value, label, count });
  return {
    industries,
    categories: taxonomy.options.category,
    subcategories: taxonomy.options.subcategory,
    leafCategories: taxonomy.options.leaf,
    periods: [option('近7天'), option('近30天')],
    leaderboards: ['rank', 'settlement', 'gmv', 'sales', 'growth'].map((value) => option(value)),
    gmvRanges: ['全部GMV', '0-50K', '50-200K', '200-500K', '500K以上'].map((value) => option(value)),
    source: 'doubao_search',
    syncedAt: now(),
  };
}

export async function importedCount(workspaceId: string): Promise<{ itemCount: number; categoryCount: number }> {
  const rows = await loadImportedProductRows(workspaceId);
  return { itemCount: rows.length, categoryCount: new Set(rows.map((row) => row.categoryPath[0] ?? '未分类')).size };
}
