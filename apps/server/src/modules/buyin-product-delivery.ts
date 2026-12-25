import { createHash } from 'node:crypto';
import { withTransaction } from '../infrastructure/postgres.js';
import { importBuyinCsv } from './product-selection/csv-importer.js';
import { requireBuyinCategory } from './buyin-categories.js';
import type { BuyinCollectionConfig } from './buyin-collection.js';

type Row = Record<string, string>;
export type SkippedProduct = { type: 'skipped'; productId: string; attempts: 3; timeRange: '3' | '4'; reason: string; rankingPeriod?: '3' | '4' };

export async function recordSkippedBuyinProduct(runId: string, workspaceId: string, config: BuyinCollectionConfig, input: unknown) {
  const item = input as SkippedProduct;
  const independent = config.deliveryMode === 'per-ranking-product-v2';
  if (!item || item.type !== 'skipped' || typeof item.productId !== 'string' || !/^\d{1,25}$/.test(item.productId) || item.attempts !== 3
    || !config.timeRanges.includes(item.timeRange) || (independent ? item.rankingPeriod !== item.timeRange : item.rankingPeriod !== undefined) || typeof item.reason !== 'string'
    || !/^(product metrics missing|video metadata incomplete: valid=\d+, target=\d+)$/.test(item.reason)) throw new Error('BUYIN_INVALID_SKIP');
  return withTransaction(async client => {
    const run = await client.query<{status: string; summary: { skippedProducts?: SkippedProduct[] } | null}>(
      'SELECT status,import_summary AS summary FROM buyin_collection_runs WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [runId, workspaceId]);
    if (run.rows[0]?.status !== 'running') throw new Error('BUYIN_COLLECTION_NOT_RUNNING');
    const receipts = await client.query<{productId: string}>('SELECT product_source_id AS "productId" FROM buyin_collection_receipts WHERE run_id=$1 AND ranking_period=$2', [runId, item.rankingPeriod ?? '']);
    if (receipts.rows.some(row => row.productId === item.productId)) throw new Error('BUYIN_ALREADY_COMMITTED');
    const skipped = run.rows[0].summary?.skippedProducts ?? [];
    const inPeriod = skipped.filter(row => row.rankingPeriod === item.rankingPeriod);
    if (inPeriod.some(row => row.productId === item.productId)) return { productId: item.productId, rankingPeriod: item.rankingPeriod, duplicate: true };
    if (receipts.rowCount! + inPeriod.length >= config.productsPerTarget) throw new Error('BUYIN_PRODUCT_LIMIT_EXCEEDED');
    skipped.push(item);
    await client.query(`UPDATE buyin_collection_runs SET import_summary=COALESCE(import_summary,'{}'::jsonb) ||
      jsonb_build_object('skippedProducts',$2::jsonb,'skippedCount',$3::int),updated_at=now() WHERE id=$1`, [runId, JSON.stringify(skipped), skipped.length]);
    return { productId: item.productId, rankingPeriod: item.rankingPeriod, duplicate: false };
  });
}
export type ProductBundle = {
  type: 'product'; productId: string; rankingPeriod?: '3' | '4';
  periods: Array<{ timeRange: '3' | '4'; product: Row; videos: Row[]; sourceExhausted: boolean; totalVideos: number | null }>;
};

export function validateProductBundle(input: unknown, config: BuyinCollectionConfig): ProductBundle {
  requireBuyinCategory(config);
  const bundle = input as ProductBundle;
  const independent = config.deliveryMode === 'per-ranking-product-v2';
  if (!bundle || bundle.type !== 'product' || typeof bundle.productId !== 'string' || !/^\d+$/.test(bundle.productId)
    || !Array.isArray(bundle.periods) || bundle.periods.length !== (independent ? 1 : config.timeRanges.length)
    || (independent ? !bundle.rankingPeriod || !config.timeRanges.includes(bundle.rankingPeriod) : bundle.rankingPeriod !== undefined)) throw new Error('BUYIN_INVALID_PRODUCT_BUNDLE');
  const seen = new Set<string>();
  for (const period of bundle.periods) {
    if (!period || !config.timeRanges.includes(period.timeRange) || seen.has(period.timeRange) || (independent && period.timeRange !== bundle.rankingPeriod)
      || !period.product || !Array.isArray(period.videos) || period.videos.length > config.videosPerProduct) throw new Error('BUYIN_INVALID_PRODUCT_BUNDLE');
    seen.add(period.timeRange);
    for (const row of [period.product, ...period.videos]) {
      if (!row || Object.values(row).some((value) => typeof value !== 'string')
        || row['商品ID'] !== bundle.productId || row['一级类目ID'] !== config.industries || row['二级类目ID'] !== config.subcategories) throw new Error('BUYIN_PRODUCT_SCOPE_MISMATCH');
    }
    if (period.product['详情状态'] !== 'OK') throw new Error('BUYIN_PRODUCT_INCOMPLETE');
    if (period.videos.length < config.videosPerProduct && (period.sourceExhausted !== true
      || (period.totalVideos !== null && (!Number.isInteger(period.totalVideos) || period.totalVideos < 0 || period.videos.length < period.totalVideos)))) throw new Error('BUYIN_VIDEO_INCOMPLETE');
    if (!period.videos.length && period.totalVideos !== 0) throw new Error('BUYIN_VIDEO_EMPTY_UNCONFIRMED');
  }
  return bundle;
}

export async function commitBuyinProduct(runId: string, workspaceId: string, config: BuyinCollectionConfig, input: unknown) {
  const bundle = validateProductBundle(input, config);
  const hash = createHash('sha256').update(JSON.stringify(bundle)).digest('hex');
  return withTransaction(async (client) => {
    // Pause/cancel and product delivery serialize on the run row.
    const run = await client.query<{ status: string; batchAt: Date; summary: { skippedProducts?: SkippedProduct[] } | null }>('SELECT status,COALESCE(started_at,created_at) AS "batchAt",import_summary AS summary FROM buyin_collection_runs WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [runId, workspaceId]);
    if (run.rows[0]?.status !== 'running') throw new Error('BUYIN_COLLECTION_NOT_RUNNING');
    const skipped = (run.rows[0].summary?.skippedProducts ?? []).filter(row => row.rankingPeriod === bundle.rankingPeriod);
    if (skipped.some(row => row.productId === bundle.productId)) throw new Error('BUYIN_ALREADY_SKIPPED');
    const existing = await client.query<{ payload_hash: string }>('SELECT payload_hash FROM buyin_collection_receipts WHERE run_id=$1 AND product_source_id=$2 AND ranking_period=$3', [runId, bundle.productId, bundle.rankingPeriod ?? '']);
    if (existing.rows[0]) {
      if (existing.rows[0].payload_hash !== hash) throw new Error('BUYIN_RECEIPT_PAYLOAD_CHANGED');
      return { productId: bundle.productId, rankingPeriod: bundle.rankingPeriod, duplicate: true };
    }
    const count = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM buyin_collection_receipts WHERE run_id=$1 AND ranking_period=$2', [runId, bundle.rankingPeriod ?? '']);
    if (count.rows[0].count + skipped.length >= config.productsPerTarget) throw new Error('BUYIN_PRODUCT_LIMIT_EXCEEDED');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`buyin-video-archive:${workspaceId}`]);
    const videoIds = new Set<string>();
    for (const period of bundle.periods) {
      await importBuyinCsv({ client, workspaceId, collectionRunId: runId, collectionBatchAt: run.rows[0].batchAt.toISOString(), replace: false,
        productsFile: 'stream:product', videosFile: 'stream:videos', dataPeriod: period.timeRange === '3' ? '近7天' : '近30天',
        rows: { products: [period.product], videos: period.videos, confirmedEmpty: period.sourceExhausted && period.totalVideos === 0 } });
      for (const video of period.videos) videoIds.add(video['视频ID']);
    }
    await client.query('INSERT INTO buyin_collection_receipts(run_id,product_source_id,payload_hash,video_count,ranking_period,video_ids) VALUES($1,$2,$3,$4,$5,$6)', [runId, bundle.productId, hash, videoIds.size, bundle.rankingPeriod ?? '', [...videoIds]]);
    await client.query(`UPDATE buyin_collection_runs SET import_summary=COALESCE(import_summary,'{}'::jsonb) ||
      jsonb_build_object('committedProducts',(SELECT count(*) FROM buyin_collection_receipts WHERE run_id=$1),
        'committedVideos',(SELECT COALESCE(sum(video_count),0) FROM buyin_collection_receipts WHERE run_id=$1),
        'currentProductId',$2::text,'categoryId',$3::text),updated_at=now() WHERE id=$1`,
    [runId, bundle.productId, config.subcategories]);
    return { productId: bundle.productId, rankingPeriod: bundle.rankingPeriod, duplicate: false };
  });
}
