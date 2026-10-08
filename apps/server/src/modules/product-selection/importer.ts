import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ProductSelectionProduct } from './types.js';
import { materializeSelectionProducts, type SelectionMaterializationResult } from './persistence.js';

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asObject = (value: unknown): JsonObject => isObject(value) ? value : {};
const asString = (value: unknown): string => value === undefined || value === null ? '' : String(value).trim();
const asNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') value = value.replace(/[%￥¥,，]/g, '');
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const asScalarNumber = (value: unknown): number | null => Array.isArray(value) ? null : asNumber(value);
const first = (...values: unknown[]) => values.find((value) => value !== undefined && value !== null && String(value).trim() !== '');

export type ImportedProduct = JsonObject & {
  title?: unknown;
  category?: unknown;
  categoryPath?: unknown;
  categoryIds?: unknown;
  imageUrl?: unknown;
  productId?: unknown;
  productUrl?: unknown;
};

const ALL_FIELDS = [
  'productId', 'brand', 'priceRaw', 'price', 'productUrl', 'totalSalesAmountRaw', 'totalSalesAmount',
  'shortVideoSalesAmountRaw', 'shortVideoSalesAmount', 'salesCountRaw', 'salesCount', 'conversionRateRaw',
  'conversionRate', 'creatorCountRaw', 'creatorCount', 'shortVideoAveragePriceRaw', 'shortVideoAveragePrice',
  'shortVideo30dSalesShareRaw', 'shortVideo30dSalesShare', 'shortVideoSalesTrend.summary', 'shortVideoSalesTrend.points', 'video.videoId',
  'video.videoUrl', 'video.commentCountRaw', 'video.commentCount', 'video.shareCountRaw', 'video.shareCount',
  'video.videoSalesAmountRaw', 'video.videoSalesAmount', 'creator.profileUrl', 'creator.followersRaw',
  'creator.followers', 'creator.accountType',
];

function categoryPathOf(item: ImportedProduct): string[] {
  const rawPath = item.categoryPath;
  const values = Array.isArray(rawPath)
    ? rawPath.map(asString)
    : asString(rawPath).split(/\s*[/>»|]\s*/).map((value) => value.trim());
  const path = values.filter(Boolean);
  return path.length ? [...new Set(path)] : [asString(item.category) || '未分类'];
}

function stableExternalId(item: ImportedProduct, disambiguator = ''): string {
  const explicit = asString(first(item.productId, item.productUrl));
  const image = asString(item.imageUrl);
  const category = asString(item.category);
  const title = asString(item.title);
  const video = asObject(item.video);
  const identity = explicit || image || `${category}\u0000${title}`;
  const suffix = disambiguator || [category, title, asString(first(item.categoryRank, item.rank)), asString(video.videoTitle), asString(video.publishedAt)].join('\u0000');
  const digest = createHash('sha256').update(`${identity}\u0000${suffix}`, 'utf8').digest('hex').slice(0, 32);
  return `doubao-baiying:${digest}`;
}

function missingFields(item: ImportedProduct): string[] {
  return ALL_FIELDS.filter((field) => {
    const parts = field.split('.');
    let value: unknown = item;
    for (const part of parts) value = asObject(value)[part];
    if (Array.isArray(value)) return value.length === 0;
    return value === undefined || value === null || value === '';
  });
}

function toProduct(item: ImportedProduct, workspaceId: string, index: number, importedAt: string, externalId?: string): ProductSelectionProduct {
  const categoryPath = categoryPathOf(item);
  const category = categoryPath[0];
  const title = asString(item.title) || `未命名商品-${index + 1}`;
  const source = asObject(item.source);
  const dataQuality = asObject(item.dataQuality);
  // 豆包文件里的 dataQuality.missingFields 可能是采集过程中的旧快照，
  // 不能用它覆盖当前 JSON 的真实值（例如 totalSalesAmount 已有值却被误标缺失）。
  // 以当前对象实际为空的字段为准，避免平台把已采集数据显示成缺失。
  const actualMissingFields = missingFields(item);
  const reportedMissingFields = Array.isArray(dataQuality.missingFields) ? dataQuality.missingFields.map(String) : [];
  const missing = [...new Set([
    ...actualMissingFields,
    ...reportedMissingFields.filter((field) => actualMissingFields.includes(field)),
  ])];
  const rank = asNumber(first(item.categoryRank, item.rank));
  const itemMetadata = {
    importedFrom: 'final_products.json',
    originalSourcePlatform: '巨量百应',
    collectionMode: '豆包浏览器采集',
    importedAt,
    dataQuality: missing.length ? 'partial' : 'complete',
    missingFields: missing,
    rawCollection: item,
    videoAppearances: item.videoAppearances ?? [],
    source,
    sourceCategory: asString(source.category) || categoryPath.join(' / '),
    collectionStatus: asString(dataQuality.collectionStatus) || 'success',
  };
  return {
    id: externalId ?? stableExternalId(item),
    workspaceId,
    title,
    categoryPath,
    categoryIds: Array.isArray(item.categoryIds) ? item.categoryIds.map(asString).filter(Boolean) : [],
    industry: category,
    price: asScalarNumber(item.price),
    // 区间 GMV 不能压成一个伪精确值；UI 会优先展示 totalSalesAmountRaw。
    // 如果来源将来返回单值，这里会自动进入数值字段。
    gmv: asScalarNumber(item.totalSalesAmount),
    sales: asScalarNumber(item.salesCount),
    commissionRate: null,
    settlement: null,
    conversionRate: asNumber(item.conversionRate),
    growth: null,
    roi: null,
    score: null,
    imageUrl: asString(item.imageUrl) || null,
    source: 'doubao_search',
    rank,
    tags: [category, '豆包采集'],
    metrics: {
      totalSalesAmount: asScalarNumber(item.totalSalesAmount),
      salesCount: asScalarNumber(item.salesCount),
      conversionRate: asNumber(item.conversionRate),
      categoryRank: rank,
    },
    metadata: {
      ...itemMetadata,
      originalItemIndex: index,
      totalSalesAmountRaw: item.totalSalesAmountRaw ?? null,
      totalSalesAmount: item.totalSalesAmount ?? null,
      shortVideoSalesAmountRaw: item.shortVideoSalesAmountRaw ?? null,
      shortVideoSalesAmount: item.shortVideoSalesAmount ?? null,
      salesCountRaw: item.salesCountRaw ?? null,
      conversionRateRaw: item.conversionRateRaw ?? null,
      creatorCountRaw: item.creatorCountRaw ?? null,
      creatorCount: item.creatorCount ?? null,
      shortVideoAveragePriceRaw: item.shortVideoAveragePriceRaw ?? null,
      shortVideoAveragePrice: item.shortVideoAveragePrice ?? null,
      shortVideo30dSalesShareRaw: item.shortVideo30dSalesShareRaw ?? null,
      shortVideo30dSalesShare: item.shortVideo30dSalesShare ?? null,
      shortVideoSalesTrend: item.shortVideoSalesTrend ?? null,
      video: item.video ?? null,
      creator: item.creator ?? null,
      brand: item.brand ?? null,
      priceRaw: item.priceRaw ?? null,
      productId: item.productId || null,
      productUrl: item.productUrl || null,
    },
  };
}

export type ImportPlan = {
  sourceFile: string;
  workspaceId: string;
  items: ProductSelectionProduct[];
  categories: string[];
  duplicateExternalIds: string[];
  missingFieldCounts: Record<string, number>;
};

export async function buildProductSelectionImport(filePath: string, workspaceId: string): Promise<ImportPlan> {
  const parsed: unknown = JSON.parse(await readFile(filePath, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('导入文件顶层必须是 JSON 数组');
  const importedAt = new Date().toISOString();
  const rawItems = parsed.map(asObject);
  const baseIds = rawItems.map((item) => stableExternalId(item));
  const occurrences = new Map<string, number>();
  const assignedIds = baseIds.map((baseId, index) => {
    const occurrence = (occurrences.get(baseId) ?? 0) + 1;
    occurrences.set(baseId, occurrence);
    if (occurrence === 1) return baseId;
    const item = rawItems[index];
    const video = asObject(item.video);
    return stableExternalId(item, [
      asString(item.category), asString(item.title), asString(first(item.categoryRank, item.rank)),
      asString(video.videoTitle), asString(video.publishedAt), String(occurrence),
    ].join('\u0000'));
  });
  const items = rawItems.map((item, index) => toProduct(item, workspaceId, index, importedAt, assignedIds[index]));
  const ids = new Set<string>();
  const duplicateExternalIds: string[] = [];
  for (const item of items) {
    if (ids.has(item.id)) duplicateExternalIds.push(item.id);
    ids.add(item.id);
  }
  const missingFieldCounts: Record<string, number> = {};
  for (const value of parsed) for (const field of missingFields(asObject(value))) missingFieldCounts[field] = (missingFieldCounts[field] ?? 0) + 1;
  return {
    sourceFile: filePath,
    workspaceId,
    items,
    categories: [...new Set(items.map((item) => item.industry))],
    duplicateExternalIds,
    missingFieldCounts,
  };
}

export async function importProductSelectionJson(filePath: string, workspaceId: string, options: { dryRun?: boolean } = {}): Promise<{
  plan: ImportPlan;
  result?: SelectionMaterializationResult;
}> {
  const plan = await buildProductSelectionImport(filePath, workspaceId);
  if (options.dryRun) return { plan };
  return { plan, result: await materializeSelectionProducts(workspaceId, plan.items) };
}
