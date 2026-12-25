import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parse } from 'csv-parse/sync';
import type { PoolClient } from 'pg';
import { withTransaction } from '../../infrastructure/postgres.js';
import { getObjectStorage } from '../../infrastructure/storage.js';
import { parseCollectedNumber } from './creator-importer.js';
import { upsertProduct } from './persistence.js';
import type { ProductSelectionProduct } from './types.js';
import { scoreProductSelectionPool } from './scoring.js';
import { csvPeriod, productPeriodSnapshot, videoPeriodSnapshot, type CsvDataPeriod } from './csv-periods.js';
import { cacheRemoteVideoCover } from '../video-cover-cache.js';

export const CSV_COLLECTION_FORMAT = 'buyin-csv-v1';
export const CSV_DATA_PERIOD = '近30天';
type Row = Record<string, string>;
const number = (value: string | undefined) => parseCollectedNumber(value).exact;
const productUrl = (id: string) => `https://buyin.jinritemai.com/dashboard/merch-picking-library/merch-promoting?id=${id}`;

function required(row: Row, fields: string[], index: number) {
  for (const field of fields) if (!row[field]?.trim()) throw new Error(`Row ${index + 2}: missing ${field}`);
  for (const field of fields.filter((key) => key.endsWith('ID'))) {
    if (!/^\d+$/.test(row[field])) throw new Error(`Row ${index + 2}: invalid ${field}`);
  }
}

export function readCollectedCsv(source: string): Row[] {
  return parse(source, { columns: true, bom: true, skip_empty_lines: true, trim: true }) as Row[];
}

export function buildCsvCollection(productRows: Row[], videoRows: Row[], workspaceId: string, importedAt = new Date().toISOString(), dataPeriod: CsvDataPeriod = CSV_DATA_PERIOD, allowEmptyVideos = false) {
  csvPeriod(dataPeriod);
  if (!productRows.length || (!videoRows.length && !allowEmptyVideos)) throw new Error('Both product and video CSV files must be non-empty');
  const ids = new Set<string>();
  productRows.forEach((row, index) => {
    required(row, ['商品ID', '商品标题', '行业类目'], index);
    if (ids.has(row['商品ID'])) throw new Error(`Duplicate product ID: ${row['商品ID']}`);
    ids.add(row['商品ID']);
  });
  const videoIds = new Set<string>();
  const videos = videoRows.map((row, index) => {
    required(row, ['商品ID', '视频ID', '发布时间'], index);
    if (!ids.has(row['商品ID'])) throw new Error(`Video references unknown product: ${row['商品ID']}`);
    const identity = `${row['商品ID']}:${row['视频ID']}`;
    if (videoIds.has(identity)) throw new Error(`Duplicate product/video pair: ${identity}`);
    videoIds.add(identity);
    const sourceUrl = row['视频链接']?.trim();
    if (sourceUrl) {
      let url: URL;
      try { url = new URL(sourceUrl); } catch { throw new Error(`Video URL/ID mismatch: ${identity}`); }
      if (url.protocol !== 'https:' || url.hostname !== 'www.douyin.com' || url.pathname !== `/video/${row['视频ID']}`) throw new Error(`Video URL/ID mismatch: ${identity}`);
    }
    const mediaUrl = row['视频媒体地址']?.trim();
    if (mediaUrl) {
      let url: URL;
      try { url = new URL(mediaUrl); } catch { throw new Error(`Video media URL invalid: ${identity}`); }
      const host = url.hostname.toLowerCase();
      const allowed = ['zjcdn.com', 'douyinvod.com', 'bytecdn.cn', 'byteimg.com'];
      if (url.protocol !== 'https:' || url.username || url.password || !allowed.some(domain => host === domain || host.endsWith('.' + domain))) {
        throw new Error(`Video media URL invalid: ${identity}`);
      }
    }
    const { ['视频链接']: _downloadOnlyUrl, ['视频媒体地址']: _mediaOnlyUrl, ...collectedFields } = row;
    const publishedAt = new Date(row['发布时间'].replace(' ', 'T') + '+08:00');
    if (!Number.isFinite(publishedAt.getTime())) throw new Error(`Invalid publish time: ${identity}`);
    const views = number(row['播放量']);
    const duration = number(row['视频时长(秒)']);
    if (views === null || !Number.isInteger(views) || views > 2147483647 || duration === null) throw new Error(`Invalid views/duration: ${identity}`);
    const conversionRate = number(row['下单转化率']);
    return {
      productSourceId: row['商品ID'], sourceVideoId: row['视频ID'], title: row['视频标题'] || `抖音视频 ${row['视频ID']}`,
      creatorName: row['带货达人'], views, conversionRate, durationSeconds: duration,
      publishedAt: publishedAt.toISOString(),
      metadata: {
        collectionFormat: CSV_COLLECTION_FORMAT, importedFrom: 'buyin_videos.csv', importedAt,
        dataPeriod, collectionPeriodDays: dataPeriod === '近7天' ? 7 : 30,
        sourceVideoId: row['视频ID'], sourceProductId: row['商品ID'],
        sourceUrl: sourceUrl || `https://www.douyin.com/video/${row['视频ID']}`,
        ...(mediaUrl ? { mediaUrl } : {}),
        productName: row['商品标题'], productUrl: productUrl(row['商品ID']),
        categoryPath: [row['行业类目'], row['二级类目']].filter(Boolean).join(' / '),
        coverUrl: row['视频封面'], creatorLevelRaw: row['达人等级'], creatorFollowers: number(row['达人粉丝数']),
        creatorRegion: row['达人地区'], publishedAt: publishedAt.toISOString(),
        likes: number(row['点赞量']), comments: number(row['评论数']), shares: number(row['分享数']),
        salesCountRaw: row['本品销量'], settlementAmountRaw: row['本品结算金额'],
        conversionRateRaw: row['下单转化率'], conversionRateExact: conversionRate,
        clickThroughRate: number(row['点击率']), durationSecondsExact: duration,
        creatorLevel: views >= 1000000 ? '头部达人' : views >= 100000 ? '腰部达人' : '素人博主',
        collectionMethod: 'buyin_csv', downloadStatus: 'link_only', mediaValidated: false,
        copyrightStatus: 'unknown', copyrightHint: '已采集原视频 ID，下载与使用前需确认授权。',
        rawCsv: collectedFields, titleMissing: !row['视频标题'],
      },
    };
  });
  const ranks = new Map<string, number>();
  const items: ProductSelectionProduct[] = productRows.map((row) => {
    const sourceId = row['商品ID'];
    const category = row['行业类目'];
    const secondaryCategory = row['二级类目'];
    const rank = (ranks.get(category) ?? 0) + 1;
    ranks.set(category, rank);
    const related = videos.filter((video) => video.productSourceId === sourceId);
    const appearances = related.map((video) => ({
      videoId: video.sourceVideoId, videoTitle: video.title,
      publishedAt: video.publishedAt, playCount: video.views, playCountRaw: String(video.views),
      totalPlayCountK: video.views / 1000, creatorName: video.creatorName,
      creator: { name: video.creatorName, followers: video.metadata.creatorFollowers },
      videoSettlementYuan: number(video.metadata.settlementAmountRaw),
      videoSalesAmountRaw: video.metadata.settlementAmountRaw,
      commentCount: video.metadata.comments, shareCount: video.metadata.shares,
    }));
    const month = number(row['近月结算金额']);
    const raw = {
      productId: sourceId, productUrl: productUrl(sourceId), title: row['商品标题'], category,
      imageUrl: row['商品主图'], price: number(row['价格']), priceRaw: row['价格'],
      categoryRank: rank, salesCount: number(row['销量']), salesCountRaw: row['销量'],
      commissionRate: number(row['佣金率']), conversionRate: number(row['转化率']), conversionRateRaw: row['转化率'],
      recentMonthSettlementWan: month === null ? null : month / 10000,
      totalPlayCountK: number(row['总播放量']) === null ? null : number(row['总播放量'])! / 1000,
      categorySettlementRaw: row['类目结算金额'],
      videoAppearances: { count: number(row['平台视频总数']), collectedCount: related.length, videos: appearances },
      video: appearances[0] ?? null, creator: appearances[0]?.creator ?? null,
      rawCsv: row, source: { collectedAt: importedAt, category, file: 'buyin_products_full.csv' },
    };
    return {
      id: `doubao-baiying:csv:${sourceId}`, workspaceId, title: row['商品标题'],
      categoryPath: [category, secondaryCategory].filter(Boolean),
      categoryIds: [row['一级类目ID'], row['二级类目ID']].filter(Boolean),
      industry: '', price: raw.price,
      gmv: null, sales: raw.salesCount, commissionRate: raw.commissionRate,
      settlement: number(row['总结算金额']), conversionRate: raw.conversionRate,
      growth: null, roi: null, score: number(row['加权综合得分']), imageUrl: raw.imageUrl || null,
      source: 'doubao_search', rank, tags: [category, '百应采集'], metrics: {},
      metadata: {
        collectionFormat: CSV_COLLECTION_FORMAT, importedFrom: 'buyin_products_full.csv', importedAt,
        selectionMode: 'creator', productId: sourceId, productUrl: raw.productUrl,
        categoryPathStartLevel: 'category',
        primaryCategoryName: category,
        primaryCategoryId: row['一级类目ID'] || null, secondaryCategoryId: row['二级类目ID'] || null,
        secondaryCategoryName: secondaryCategory || null,
        rawCollection: raw, dataPeriod, collectionPeriodDays: dataPeriod === '近7天' ? 7 : 30, conversionRateRaw: row['转化率'],
        sourceScoring: {
          recentMonthSettlementScore: null, recentWeekShare: number(row['近周占比']),
          recentWeekShareScore: number(row['近周占比得分']),
          categorySettlementPerThousandPlays: number(row['千次播放结算金额（类目结算金额/总播放量）']),
          categoryEfficiencyRank: number(row['千次播放结算排名']),
          categoryEfficiencyScore: number(row['千次播放结算得分']),
          total: number(row['加权综合得分']), missingFields: [], provenance: 'collected_csv',
        },
      },
    };
  });
  return { items: scoreProductSelectionPool(items), videos, categories: Object.fromEntries(ranks), productsWithoutVideos: items.filter((item) => !videos.some((video) => video.productSourceId === item.metadata.productId)).map((item) => ({ productId: item.metadata.productId, title: item.title })) };
}

type DeletedObject = { bucket: string; objectKey: string };
type CleanupSummary = { products: number; videos: number; productMetrics: number; assets: number; objects: DeletedObject[] };
type ImportedVideoCover = { materialId: string; sourceVideoId: string; sourceCoverUrl: string };

const staleProductMetadataFields = [
  'csvPeriods', 'rawCollection', 'dataPeriod', 'collectionPeriodDays', 'collectionBatchId',
  'collectionRunId', 'collectionBatchAt', 'collectionSourceFiles', 'importedAt', 'sourceScoring',
];
const staleVideoMetadataFields = [
  'csvPeriods', 'dataPeriod', 'collectionPeriodDays', 'collectionBatchId', 'collectionRunId',
  'collectionBatchAt', 'collectionSourceFiles', 'importedAt', 'rawCsv', 'productName', 'productUrl', 'categoryPath',
  'creatorLevelRaw', 'creatorFollowers', 'creatorRegion', 'publishedAt', 'likes', 'comments',
  'shares', 'salesCountRaw', 'settlementAmountRaw', 'conversionRateRaw', 'conversionRateExact',
  'clickThroughRate', 'durationSecondsExact', 'creatorLevel', 'titleMissing',
];
const isUuid = (value: string | null): value is string => Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value));

export async function removeStalePeriod(
  client: PoolClient,
  workspaceId: string,
  dataPeriod: CsvDataPeriod,
  productSourceIds: string[],
  videoKeys: string[],
  primaryCategoryIds: string[],
  expiryCutoff?: Date,
): Promise<CleanupSummary> {
  // A collection expires as one batch so its original scoring peer set cannot shrink.
  // Legacy imports without a task timestamp use their actual import time.
  const expiry = (metadata: string) => `($7::text IS NULL OR COALESCE(
    ${metadata}->'csvPeriods'->$2->'metadata'->>'collectionBatchAt',
    ${metadata}->'csvPeriods'->$2->'metadata'->>'importedAt',
    ${metadata}->>'collectionBatchAt', ${metadata}->>'importedAt')::timestamptz <= $7::timestamptz)`;
  const cutoff = expiryCutoff?.toISOString() ?? null;
  const products = await client.query<{ id: string; orphaned: boolean }>(`WITH stale AS (
      SELECT id, metadata,
        CASE WHEN metadata ? 'csvPeriods' THEN COALESCE(metadata->'csvPeriods', '{}'::jsonb) - $2 ELSE '{}'::jsonb END AS remaining_periods
      FROM products
      WHERE workspace_id=$1 AND external_platform='doubao_search'
        AND metadata->>'collectionFormat'=$3 AND COALESCE(metadata->>'selectionMode','creator')='creator'
        AND ((metadata ? 'csvPeriods' AND (metadata->'csvPeriods') ? $2) OR (NOT metadata ? 'csvPeriods' AND metadata->>'dataPeriod'=$2))
        AND ${expiry('metadata')}
        AND external_id <> ALL($4::text[])
        AND (cardinality($6::text[])=0 OR metadata->>'primaryCategoryId'=ANY($6::text[]))
    )
    UPDATE products AS product SET
      title=CASE WHEN product.metadata->>'dataPeriod'=$2 THEN COALESCE((stale.remaining_periods->(CASE WHEN $2='近7天' THEN '近30天' ELSE '近7天' END))->>'title',product.title) ELSE product.title END,
      metadata=CASE WHEN stale.remaining_periods='{}'::jsonb
        THEN (product.metadata - $5::text[]) || jsonb_build_object('collectionRetainedForReference',true)
        ELSE (CASE WHEN product.metadata->>'dataPeriod'=$2 THEN
          (product.metadata - $5::text[]) || COALESCE(stale.remaining_periods->(CASE WHEN $2='近7天' THEN '近30天' ELSE '近7天' END)->'metadata','{}'::jsonb)
          ELSE product.metadata END) || jsonb_build_object('csvPeriods',stale.remaining_periods) END,
      status=CASE WHEN stale.remaining_periods='{}'::jsonb THEN 'archived' ELSE product.status END,
      updated_at=now()
    FROM stale WHERE product.id=stale.id
    RETURNING product.id, (stale.remaining_periods='{}'::jsonb) AS orphaned`,
  [workspaceId, dataPeriod, CSV_COLLECTION_FORMAT, productSourceIds, staleProductMetadataFields, primaryCategoryIds, cutoff]);

  const videos = await client.query<{ id: string; assetId: string | null; coverAssetId: string | null; orphaned: boolean }>(`WITH stale AS (
      SELECT v.id, v.asset_id, v.metadata->>'coverAssetId' AS cover_asset_id, v.metadata,
        v.metadata->'csvPeriods'->(CASE WHEN $2='近7天' THEN '近30天' ELSE '近7天' END) AS other_period,
        CASE WHEN v.metadata ? 'csvPeriods' THEN COALESCE(v.metadata->'csvPeriods', '{}'::jsonb) - $2 ELSE '{}'::jsonb END AS remaining_periods
      FROM video_materials v
      JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
      WHERE v.workspace_id=$1 AND v.metadata->>'collectionFormat'=$3
        AND ((v.metadata ? 'csvPeriods' AND (v.metadata->'csvPeriods') ? $2) OR (NOT v.metadata ? 'csvPeriods' AND v.metadata->>'dataPeriod'=$2))
        AND ${expiry('v.metadata')}
        AND ((v.metadata->>'sourceProductId') || ':' || (v.metadata->>'sourceVideoId')) <> ALL($4::text[])
        AND (cardinality($6::text[])=0 OR p.metadata->>'primaryCategoryId'=ANY($6::text[]))
    )
    UPDATE video_materials AS video SET
      title=COALESCE(CASE WHEN video.metadata->>'dataPeriod'=$2 THEN stale.other_period->>'title' END,video.title),
      creator_name=COALESCE(CASE WHEN video.metadata->>'dataPeriod'=$2 THEN stale.other_period->>'creatorName' END,video.creator_name),
      views=COALESCE(CASE WHEN video.metadata->>'dataPeriod'=$2 THEN (stale.other_period->>'views')::bigint END,video.views),
      conversion_rate=COALESCE(CASE WHEN video.metadata->>'dataPeriod'=$2 THEN (stale.other_period->>'conversionRate')::numeric END,video.conversion_rate),
      duration_seconds=COALESCE(CASE WHEN video.metadata->>'dataPeriod'=$2 THEN (stale.other_period->>'durationSeconds')::int END,video.duration_seconds),
      metadata=CASE WHEN stale.remaining_periods='{}'::jsonb
        THEN ((video.metadata - $5::text[]) || jsonb_build_object('archivedAt',now()::text,'collectionRetainedForReference',true))
        ELSE (CASE WHEN video.metadata->>'dataPeriod'=$2 THEN
          (video.metadata - $5::text[]) || COALESCE(stale.other_period->'metadata','{}'::jsonb)
          ELSE video.metadata END) || jsonb_build_object('csvPeriods',stale.remaining_periods) END,
      updated_at=now()
    FROM stale WHERE video.id=stale.id
    RETURNING video.id, stale.asset_id AS "assetId", stale.cover_asset_id AS "coverAssetId", (stale.remaining_periods='{}'::jsonb) AS orphaned`,
  [workspaceId, dataPeriod, CSV_COLLECTION_FORMAT, videoKeys, staleVideoMetadataFields, primaryCategoryIds, cutoff]);

  const orphanedVideoIds = videos.rows.filter((row) => row.orphaned).map((row) => row.id);
  const deletableVideos = orphanedVideoIds.length
    ? await client.query<{ id: string; assetId: string | null; coverAssetId: string | null }>(`SELECT v.id,v.asset_id AS "assetId",v.metadata->>'coverAssetId' AS "coverAssetId"
        FROM video_materials v WHERE v.workspace_id=$1 AND v.id=ANY($2::uuid[])
          AND NOT EXISTS (SELECT 1 FROM generation_tasks t WHERE t.workspace_id=$1 AND t.video_id=v.id)
          AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.workspace_id=$1 AND c.video_id=v.id)
          AND NOT EXISTS (SELECT 1 FROM workflows w WHERE w.workspace_id=$1 AND w.video_id=v.id)
          AND NOT EXISTS (SELECT 1 FROM material_metrics m WHERE m.workspace_id=$1 AND m.video_material_id=v.id)
          AND NOT EXISTS (SELECT 1 FROM attribution_records a WHERE a.workspace_id=$1 AND a.video_material_id=v.id)
          AND NOT EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.workspace_id=$1 AND j.result_material_id=v.id)
          AND NOT EXISTS (SELECT 1 FROM fission_batch_items i WHERE i.workspace_id=$1 AND i.source_video_id=v.id)
          AND NOT EXISTS (SELECT 1 FROM resource_items r WHERE r.material_id=v.id)
        FOR UPDATE`, [workspaceId, orphanedVideoIds])
    : { rows: [] };
  const deletedVideos = deletableVideos.rows.length
    ? await client.query<{ id: string }>('DELETE FROM video_materials WHERE workspace_id=$1 AND id=ANY($2::uuid[]) RETURNING id', [workspaceId, deletableVideos.rows.map((row) => row.id)])
    : { rows: [] };

  const orphanedProductIds = products.rows.filter((row) => row.orphaned).map((row) => row.id);
  const deletableProducts = orphanedProductIds.length
    ? await client.query<{ id: string }>(`SELECT p.id FROM products p WHERE p.workspace_id=$1 AND p.id=ANY($2::uuid[])
        AND NOT EXISTS (SELECT 1 FROM video_materials v WHERE v.workspace_id=$1 AND v.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM generation_tasks t WHERE t.workspace_id=$1 AND t.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.workspace_id=$1 AND c.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM workflows w WHERE w.workspace_id=$1 AND w.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.workspace_id=$1 AND o.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.workspace_id=$1 AND j.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM fission_batch_items i WHERE i.workspace_id=$1 AND i.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM fission_transcript_correction_memory m WHERE m.workspace_id=$1 AND m.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM selection_snapshot_items r WHERE r.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM product_fact_records f WHERE f.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM product_fact_source_grants f WHERE f.product_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM reference_name_observations o WHERE o.product_id=p.id)
        FOR UPDATE`, [workspaceId, orphanedProductIds])
    : { rows: [] };
  const metricIds = expiryCutoff ? orphanedProductIds : deletableProducts.rows.map(row => row.id);
  const deletedMetrics = metricIds.length
    ? await client.query<{ id: string }>('DELETE FROM product_metrics WHERE workspace_id=$1 AND product_id=ANY($2::uuid[]) RETURNING id', [workspaceId, metricIds])
    : { rows: [] };
  const deletedProducts = deletableProducts.rows.length
    ? await client.query<{ id: string }>('DELETE FROM products WHERE workspace_id=$1 AND id=ANY($2::uuid[]) RETURNING id', [workspaceId, deletableProducts.rows.map((row) => row.id)])
    : { rows: [] };

  if (expiryCutoff) {
    // Only retire assets detached by this sweep. A reference in any workspace keeps the object alive.
    const assetIds = [...new Set(deletableVideos.rows.flatMap(row => [row.assetId, row.coverAssetId]).filter(isUuid))];
    const retired = await client.query<{ id: string }>(`UPDATE assets a SET status='deleted',deleted_at=now(),updated_at=now()
      WHERE a.workspace_id=$1 AND a.id=ANY($2::uuid[]) AND a.deleted_at IS NULL AND a.storage_object_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM video_materials v WHERE v.asset_id=a.id OR v.metadata->>'coverAssetId'=a.id::text)
        AND NOT EXISTS(SELECT 1 FROM resource_items r WHERE r.asset_id=a.id)
        AND NOT EXISTS(SELECT 1 FROM assets child WHERE child.source_asset_id=a.id)
        AND NOT EXISTS(SELECT 1 FROM generation_tasks t WHERE t.input_asset_id=a.id OR t.output_asset_id=a.id)
        AND NOT EXISTS(SELECT 1 FROM generation_versions g WHERE a.id=ANY(g.input_asset_ids) OR a.id=ANY(g.output_asset_ids))
        AND NOT EXISTS(SELECT 1 FROM fission_original_shots s WHERE s.asset_id=a.id)
      RETURNING a.storage_object_id AS id`, [workspaceId, assetIds]);
    await client.query(`WITH retired AS (UPDATE storage_objects o SET retired_at=now()
      WHERE o.id=ANY($1::uuid[]) AND o.retired_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM assets a WHERE a.storage_object_id=o.id AND a.deleted_at IS NULL)
      RETURNING o.id)
      INSERT INTO resource_storage_cleanup(storage_object_id) SELECT id FROM retired ON CONFLICT DO NOTHING`,
    [retired.rows.map(row => row.id)]);
    return { products: deletedProducts.rows.length, videos: deletedVideos.rows.length, productMetrics: deletedMetrics.rows.length, assets: retired.rows.length, objects: [] };
  }
  const rootAssetIds = [...new Set(videos.rows.filter((row) => row.orphaned)
    .flatMap((row) => [row.assetId, row.coverAssetId]).filter(isUuid))];
  if (!rootAssetIds.length) {
    return { products: deletedProducts.rows.length, videos: deletedVideos.rows.length, productMetrics: deletedMetrics.rows.length, assets: 0, objects: [] };
  }
  const assetTree = await client.query<{ id: string; bucket: string; objectKey: string; depth: number }>(`WITH RECURSIVE tree AS (
      SELECT id,bucket,object_key AS "objectKey",0 AS depth FROM assets WHERE workspace_id=$1 AND id=ANY($2::uuid[])
      UNION ALL
      SELECT child.id,child.bucket,child.object_key AS "objectKey",tree.depth+1
      FROM assets child JOIN tree ON child.source_asset_id=tree.id WHERE child.workspace_id=$1
    ) SELECT DISTINCT ON (id) id,bucket,"objectKey",depth FROM tree ORDER BY id,depth DESC`, [workspaceId, rootAssetIds]);
  const objects: DeletedObject[] = [];
  for (const asset of [...assetTree.rows].sort((left, right) => right.depth - left.depth)) {
    const deleted = await client.query<{ bucket: string; objectKey: string }>(`DELETE FROM assets a WHERE a.workspace_id=$1 AND a.id=$2
        AND NOT EXISTS (SELECT 1 FROM video_materials v WHERE v.workspace_id=$1 AND (v.asset_id=a.id OR v.metadata->>'coverAssetId'=a.id::text))
        AND NOT EXISTS (SELECT 1 FROM generation_tasks t WHERE t.workspace_id=$1 AND (t.input_asset_id=a.id OR t.output_asset_id=a.id))
        AND NOT EXISTS (SELECT 1 FROM generation_versions v WHERE v.workspace_id=$1 AND (a.id=ANY(v.input_asset_ids) OR a.id=ANY(v.output_asset_ids)))
        AND NOT EXISTS (SELECT 1 FROM fission_original_shots s WHERE s.workspace_id=$1 AND s.asset_id=a.id)
        AND NOT EXISTS (SELECT 1 FROM assets child WHERE child.workspace_id=$1 AND child.source_asset_id=a.id)
      RETURNING bucket,object_key AS "objectKey"`, [workspaceId, asset.id]);
    objects.push(...deleted.rows);
    if (!deleted.rowCount) {
      const retired = await client.query<{ bucket: string; objectKey: string }>(`UPDATE assets a SET status='deleted',deleted_at=COALESCE(deleted_at,now()),updated_at=now()
        WHERE a.workspace_id=$1 AND a.id=$2
          AND NOT EXISTS (SELECT 1 FROM video_materials v WHERE v.workspace_id=$1 AND v.metadata->>'archivedAt' IS NULL
            AND (v.asset_id=a.id OR v.metadata->>'coverAssetId'=a.id::text))
        RETURNING bucket,object_key AS "objectKey"`, [workspaceId, asset.id]);
      objects.push(...retired.rows);
    }
  }
  return { products: deletedProducts.rows.length, videos: deletedVideos.rows.length, productMetrics: deletedMetrics.rows.length, assets: objects.length, objects };
}

async function cacheImportedVideoCovers(workspaceId: string, targets: ImportedVideoCover[]) {
  const uniqueTargets = [...new Map(targets.map((target) => [target.materialId, target])).values()];
  if (!uniqueTargets.length || !getObjectStorage().isConfigured()) {
    return { cached: 0, failed: 0, skipped: uniqueTargets.length };
  }

  let cursor = 0;
  let cached = 0;
  let failed = 0;
  const worker = async () => {
    while (cursor < uniqueTargets.length) {
      const target = uniqueTargets[cursor++];
      try {
        await cacheRemoteVideoCover(workspaceId, target.materialId, target.sourceCoverUrl);
        cached += 1;
      } catch {
        failed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, uniqueTargets.length) }, worker));
  return { cached, failed, skipped: 0 };
}

export async function importBuyinCsv(options: { productsFile: string; videosFile: string; workspaceId: string; dataPeriod: CsvDataPeriod; dryRun?: boolean; replace?: boolean; collectionRunId?: string; collectionBatchAt?: string; primaryCategoryIds?: string[]; client?: PoolClient; rows?: { products: Row[]; videos: Row[]; confirmedEmpty: boolean } }) {
  const dataPeriod = csvPeriod(options.dataPeriod);
  const [productsCsv, videosCsv] = options.rows
    ? [JSON.stringify(options.rows.products), JSON.stringify(options.rows.videos)]
    : await Promise.all([readFile(options.productsFile, 'utf8'), readFile(options.videosFile, 'utf8')]);
  const plan = buildCsvCollection(options.rows?.products ?? readCollectedCsv(productsCsv), options.rows?.videos ?? readCollectedCsv(videosCsv), options.workspaceId, undefined, dataPeriod, options.rows?.confirmedEmpty);
  const collectionBatchId = createHash('sha256').update(dataPeriod).update('\0').update(productsCsv).update('\0').update(videosCsv).digest('hex');
  for (const entry of [...plan.items, ...plan.videos]) Object.assign(entry.metadata, {
    collectionBatchId,
    collectionRunId: options.collectionRunId ?? null,
    collectionBatchAt: options.collectionBatchAt ?? entry.metadata.importedAt,
    collectionSourceFiles: { products: options.productsFile, videos: options.videosFile },
  });
  for (const item of plan.items) item.metadata.csvPeriods = { [dataPeriod]: productPeriodSnapshot(item) };
  for (const video of plan.videos) Object.assign(video.metadata, { csvPeriods: { [dataPeriod]: videoPeriodSnapshot(video) } });
  const summary = { dataPeriod, collectionBatchId, products: plan.items.length, videos: plan.videos.length, categories: plan.categories, productsWithoutVideos: plan.productsWithoutVideos };
  const transaction = options.client
    ? async <T>(callback: (client: PoolClient) => Promise<T>): Promise<T> => callback(options.client!)
    : withTransaction;
  const result = await transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`creator-import:${options.workspaceId}`]);
    const workspace = await client.query('SELECT name FROM workspaces WHERE id=$1', [options.workspaceId]);
    if (!workspace.rowCount) throw new Error('Workspace not found');
    if (options.dryRun) return { dryRun: true, workspace: workspace.rows[0].name, ...summary };
    if (!options.client) {
      await client.query('SELECT id FROM products WHERE workspace_id=$1 ORDER BY id FOR UPDATE', [options.workspaceId]);
      await client.query('SELECT id FROM video_materials WHERE workspace_id=$1 ORDER BY id FOR UPDATE', [options.workspaceId]);
    }
    let cleanup: CleanupSummary = { products: 0, videos: 0, productMetrics: 0, assets: 0, objects: [] };
    if (options.replace) {
      cleanup = await removeStalePeriod(
        client,
        options.workspaceId,
        dataPeriod,
        plan.items.map((item) => String(item.metadata.productId)),
        plan.videos.map((video) => `${video.productSourceId}:${video.sourceVideoId}`),
        options.primaryCategoryIds ?? [],
      );
    }
    const productIds = new Map<string, string>();
    for (const item of plan.items) productIds.set(String(item.metadata.productId), await upsertProduct(client, options.workspaceId, item));
    const coverTargets = new Map<string, ImportedVideoCover>();
    const unavailable = await client.query<{url:string}>(`SELECT DISTINCT source_url AS url FROM video_download_jobs
      WHERE workspace_id=$1 AND source_metadata->>'sourceUnavailable'='true'`, [options.workspaceId]);
    const unavailableVideoIds = new Set(unavailable.rows.flatMap(row => /^https:\/\/www\.douyin\.com\/video\/(\d+)(?:[/?#]|$)/.exec(row.url)?.[1] ?? []));
    for (const video of plan.videos) {
      if (unavailableVideoIds.has(video.sourceVideoId)) continue;
      const saved = await client.query<{ id: string }>(`INSERT INTO video_materials(workspace_id,product_id,title,source_platform,creator_name,views,conversion_rate,duration_seconds,metadata,review_status)
        VALUES($1,$2,$3,'抖音',$4,$5,$6,$7,$8::jsonb,'pending')
        ON CONFLICT (workspace_id,product_id,(metadata->>'sourceVideoId')) WHERE metadata->>'collectionFormat'='buyin-csv-v1'
        DO UPDATE SET title=EXCLUDED.title,creator_name=EXCLUDED.creator_name,views=EXCLUDED.views,conversion_rate=EXCLUDED.conversion_rate,
          duration_seconds=EXCLUDED.duration_seconds,metadata=((video_materials.metadata ||
            (EXCLUDED.metadata - ARRAY['downloadStatus','mediaValidated','copyrightStatus','copyrightHint'] -
              CASE WHEN NULLIF(video_materials.metadata->>'coverAssetId','') IS NOT NULL
              THEN ARRAY['coverUrl'] ELSE ARRAY[]::text[] END))-ARRAY['archivedAt','collectionRetainedForReference']) ||
          jsonb_build_object('csvPeriods',COALESCE(video_materials.metadata->'csvPeriods','{}'::jsonb) || (EXCLUDED.metadata->'csvPeriods')) ||
          CASE WHEN video_materials.asset_id IS NOT NULL AND video_materials.metadata->>'mediaValidated'='true'
          THEN jsonb_build_object('mediaValidated',true,'downloadStatus','downloaded') ELSE '{}'::jsonb END,updated_at=now()
        RETURNING id`,
      [options.workspaceId, productIds.get(video.productSourceId), video.title, video.creatorName, video.views, video.conversionRate ?? 0, Math.round(video.durationSeconds), JSON.stringify(video.metadata)]);
      const materialId = saved.rows[0]?.id;
      if (materialId && typeof video.metadata.coverUrl === 'string' && video.metadata.coverUrl.trim()) {
        coverTargets.set(materialId, { materialId, sourceVideoId: video.sourceVideoId, sourceCoverUrl: video.metadata.coverUrl });
      }
    }
    if (options.collectionRunId) {
      for (const item of plan.items) {
        const sourceId = String(item.metadata.productId);
        await client.query(`INSERT INTO buyin_collection_snapshots(run_id,source_product_id,data_period,product,videos,collected_at)
          VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6::timestamptz)
          ON CONFLICT (run_id,source_product_id,data_period) DO UPDATE SET
            product=EXCLUDED.product,videos=EXCLUDED.videos,collected_at=EXCLUDED.collected_at`,
        [options.collectionRunId, sourceId, dataPeriod, JSON.stringify(productPeriodSnapshot(item)),
          JSON.stringify(plan.videos.filter(video => video.productSourceId === sourceId && !unavailableVideoIds.has(video.sourceVideoId)).map(videoPeriodSnapshot)),
          item.metadata.importedAt]);
      }
    }
    await client.query(`INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'data-sources',$2::jsonb)
      ON CONFLICT(workspace_id,section) DO UPDATE SET values=workspace_settings.values || EXCLUDED.values,updated_at=now()`,
    [options.workspaceId, JSON.stringify({ legacyVideoCatalogueEnabled: false, buyinCsvImportedAt: new Date().toISOString(), buyinCsvProducts: plan.items.length, buyinCsvVideos: plan.videos.length })]);
    return { workspace: workspace.rows[0].name, cleanup, coverTargets: [...coverTargets.values()], ...summary };
  });
  if ('dryRun' in result) return result;
  // Streaming callers own the commit; cover network work must not precede it.
  if (options.client) return { dryRun: false, ...result };
  // A removed publisher record may still have workspace references. GC is deferred.
  const deletedObjectCount = 0;
  const covers = await cacheImportedVideoCovers(options.workspaceId, result.coverTargets);
  return {
    dryRun: false,
    ...result,
    covers,
    cleanup: { ...result.cleanup, objectFilesDeleted: deletedObjectCount, objectFilesPending: result.cleanup.objects.length - deletedObjectCount },
  };
}
