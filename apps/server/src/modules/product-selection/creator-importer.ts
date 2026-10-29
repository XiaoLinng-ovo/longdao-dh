import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { withTransaction } from '../../infrastructure/postgres.js';
import { upsertProduct } from './persistence.js';
import type { ProductSelectionProduct } from './types.js';

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => value == null ? '' : String(value).trim();
function collectedImageUrl(item: JsonObject): string | null {
  for (const candidate of [item.mainImageUrl, item.imageUrl]) {
    const value = text(candidate);
    try {
      if (['http:', 'https:'].includes(new URL(value).protocol)) return value;
    } catch { /* Missing or invalid source images remain absent. */ }
  }
  return null;
}
export const CREATOR_COLLECTION_FORMAT = 'buyin-creator-v1';

/** Preserve ranges and lower bounds as raw text; they are not exact scoring inputs. */
export function parseCollectedNumber(value: unknown): { raw: string | null; exact: number | null; lowerBound: number | null } {
  const raw = text(value) || null;
  const normalized = (raw ?? '').replace(/[¥￥,%，\s]/gu, '');
  const match = normalized.match(/^(\d+(?:\.\d+)?)(千|万|亿)?(\+|以上)?$/u);
  if (!match) return { raw, exact: null, lowerBound: null };
  const exponent = match[2] === '千' ? 3 : match[2] === '万' ? 4 : match[2] === '亿' ? 8 : 0;
  // Parse the scaled decimal directly, avoiding artifacts such as 1.14 * 10000 = 11399.999999999998.
  const number = Number(`${match[1]}e${exponent}`);
  return { raw, exact: match[3] ? null : number, lowerBound: number };
}

export function creatorPeriodFields(collection: JsonObject, period = '7d'): JsonObject {
  const key = period === '30d' || period === '近30天' ? '30d' : '7d';
  const metrics = object(object(collection.periodMetrics)[key]);
  const settlement = parseCollectedNumber(metrics.settlement);
  const sales = parseCollectedNumber(metrics.salesVolume);
  const promoters = parseCollectedNumber(metrics.promoters);
  const conversion = parseCollectedNumber(metrics.conversion);
  const declaredCount = object(collection.videoCount)[key] ?? (key === '7d' ? collection.videoList7dTotal : null);
  return {
    dataPeriod: key === '30d' ? '近30天' : '近7天',
    settlement: settlement.exact,
    settlementAmountRaw: settlement.raw,
    settlementLowerBound: settlement.lowerBound,
    salesCount: sales.exact,
    salesCountRaw: sales.raw,
    creatorCount: promoters.exact,
    creatorCountRaw: promoters.raw,
    conversionRate: conversion.exact,
    conversionRateRaw: conversion.raw,
    productExposureRaw: text(metrics.views) || null,
    contentCountRaw: text(metrics.contents) || null,
    declaredVideoCount: parseCollectedNumber(declaredCount).exact,
  };
}

export function buildCreatorCollection(parsed: unknown, workspaceId: string, sourceFile: string, importedAt = new Date().toISOString()): ProductSelectionProduct[] {
  const root = object(parsed);
  if (root.sourcePlatform !== '巨量百应' || root.targetMode !== 'creator' || !Array.isArray(root.products) || !root.products.length) {
    throw new Error('需要巨量百应 creator 格式的非空 products 数组；空文件不能用于清空数据。');
  }
  const seen = new Set<string>();
  const ranks = new Map<string, number>();
  return root.products.map((value, index) => {
    const item = object(value);
    const sourceId = text(item.sourceProductId);
    const title = text(item.title);
    const category = text(item.category);
    if (typeof item.sourceProductId !== 'string' || !/^\d+$/u.test(sourceId) || !title || !category) throw new Error(`第 ${index + 1} 个商品缺少字符串商品ID、标题或类目`);
    if (seen.has(sourceId)) throw new Error(`文件内商品ID重复：${sourceId}`);
    seen.add(sourceId);
    const price = parseCollectedNumber(object(item.price).value).exact;
    const commissionRate = parseCollectedNumber(item.commissionRate).exact;
    const imageUrl = collectedImageUrl(item);
    const fields = creatorPeriodFields(item);
    const rank = (ranks.get(category) ?? 0) + 1;
    ranks.set(category, rank);
    const videos: JsonObject[] = (Array.isArray(item.videos7d) ? item.videos7d : []).map((entry) => {
      const video = object(entry);
      return { ...video, videoTitle: video.title ?? null, publishedAt: video.publishTime ?? null,
        creatorName: video.creator ?? null, creator: { name: video.creator ?? null, followers: parseCollectedNumber(video.creatorFollowers).exact },
        commentCount: parseCollectedNumber(video.comments).exact, shareCount: parseCollectedNumber(video.shares).exact };
    });
    const primary: JsonObject = videos.find((video) => text(video.videoUrl)) ?? {};
    const month = parseCollectedNumber(object(object(item.periodMetrics)['30d']).settlement).exact;
    const week = parseCollectedNumber(object(object(item.periodMetrics)['7d']).settlement).exact;
    const rawCollection = {
      ...item, ...fields, collectionFormat: CREATOR_COLLECTION_FORMAT,
      originalCollection: item, productId: sourceId, price, priceRaw: object(item.price).raw ?? null, imageUrl,
      categoryRank: rank, commissionRate, commissionRateRaw: text(item.commissionRate) || null,
      recentMonthSettlementWan: month == null ? null : month / 10_000,
      recentWeekSettlementWan: week == null ? null : week / 10_000,
      // 商品曝光数不是视频播放量；总结算金额不是GMV。
      totalSalesAmount: null, totalSalesAmountRaw: null, totalPlayCountK: null,
      videoAppearances: { count: fields.declaredVideoCount, videos }, video: primary,
      creator: object(primary.creator),
      source: { collectedAt: root.lastUpdated ?? null, entryPoint: root.entryPoint ?? null },
    };
    return {
      id: `doubao-baiying:creator:${sourceId}`, workspaceId, title,
      categoryPath: [category], categoryIds: [], industry: category, price,
      gmv: null, sales: fields.salesCount as number | null, commissionRate,
      settlement: fields.settlement as number | null, conversionRate: fields.conversionRate as number | null,
      growth: null, roi: null, score: null, imageUrl, source: 'doubao_search', rank,
      tags: [category, '豆包采集', '达人'], metrics: {},
      metadata: {
        importedFrom: basename(sourceFile), collectionFormat: CREATOR_COLLECTION_FORMAT,
        selectionMode: 'creator', importedAt, originalSourcePlatform: '巨量百应',
        ...fields, commissionRateRaw: text(item.commissionRate) || null,
        collectionMode: '豆包浏览器采集', dataQuality: 'partial', originalItemIndex: index,
        productId: sourceId, productUrl: item.productUrl ?? null, priceRaw: rawCollection.priceRaw,
        rawCollection, periodMetrics: item.periodMetrics,
      },
    };
  });
}

export async function importCreatorCollection(filePath: string, workspaceId: string, options: {
  replace?: boolean; dryRun?: boolean; backupDirectory: string;
  transaction?: typeof withTransaction;
}) {
  const source = JSON.parse(await readFile(filePath, 'utf8')) as unknown;
  const items = buildCreatorCollection(source, workspaceId, filePath);
  const scope = `workspace_id = $1 AND external_platform = 'doubao_search'
    AND (metadata->>'importedFrom' = 'final_products.json' OR metadata->>'collectionFormat' = '${CREATOR_COLLECTION_FORMAT}')
    AND COALESCE(metadata->>'selectionMode', 'creator') = 'creator'`;
  return (options.transaction ?? withTransaction)(async (client) => {
    // Append and replace imports for this workspace share the same lock.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`creator-import:${workspaceId}`]);
    const existing = await client.query(`SELECT * FROM commerce.products WHERE ${scope} AND status = 'active' ORDER BY id FOR UPDATE`, [workspaceId]);
    const counts = Object.fromEntries([...new Set(items.map((item) => item.industry))].map((category) => [category, items.filter((item) => item.industry === category).length]));
    if (options.dryRun) return { dryRun: true, existingCount: existing.rowCount, inputCount: items.length, categories: counts };
    // Write a complete recoverable product + metrics snapshot before any modification.
    const ids = existing.rows.map((row) => row.id);
    const metrics = await client.query('SELECT * FROM commerce.product_metrics WHERE workspace_id = $1 AND product_id = ANY($2::uuid[]) ORDER BY id', [workspaceId, ids]);
    await mkdir(options.backupDirectory, { recursive: true });
    const backupPath = join(options.backupDirectory, `creator-products-${Date.now()}.json`);
    await writeFile(backupPath, JSON.stringify({ workspaceId, createdAt: new Date().toISOString(), mode: options.replace ? 'replace' : 'append', products: existing.rows, productMetrics: metrics.rows }, null, 2), { flag: 'wx' });
    let archivedCount = 0;
    if (options.replace) {
      const result = await client.query(`UPDATE commerce.products SET status = 'archived', updated_at = now() WHERE ${scope} AND status = 'active'`, [workspaceId]);
      archivedCount = result.rowCount ?? 0;
    }
    const productIds: string[] = [];
    for (const item of items) productIds.push(await upsertProduct(client, workspaceId, item));
    const active = await client.query(`SELECT count(*)::int AS count FROM commerce.products WHERE ${scope} AND status = 'active'`, [workspaceId]);
    return { dryRun: false, inputCount: items.length, archivedCount, activeCount: active.rows[0].count, categories: counts, backupPath, productIds };
  });
}
