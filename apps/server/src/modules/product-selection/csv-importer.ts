import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { withTransaction } from '../../infrastructure/postgres.js';
import { parseCollectedNumber } from './creator-importer.js';
import { upsertProduct } from './persistence.js';
import type { ProductSelectionProduct } from './types.js';
import { scoreProductSelectionPool } from './scoring.js';
import { csvPeriod, productPeriodSnapshot, videoPeriodSnapshot, type CsvDataPeriod } from './csv-periods.js';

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

export function buildCsvCollection(productRows: Row[], videoRows: Row[], workspaceId: string, importedAt = new Date().toISOString(), dataPeriod: CsvDataPeriod = CSV_DATA_PERIOD) {
  csvPeriod(dataPeriod);
  if (!productRows.length || !videoRows.length) throw new Error('Both product and video CSV files must be non-empty');
  const ids = new Set<string>();
  productRows.forEach((row, index) => {
    required(row, ['商品ID', '商品标题', '行业类目'], index);
    if (ids.has(row['商品ID'])) throw new Error(`Duplicate product ID: ${row['商品ID']}`);
    ids.add(row['商品ID']);
  });
  const videoIds = new Set<string>();
  const videos = videoRows.map((row, index) => {
    required(row, ['商品ID', '视频ID', '视频链接', '发布时间'], index);
    if (!ids.has(row['商品ID'])) throw new Error(`Video references unknown product: ${row['商品ID']}`);
    const identity = `${row['商品ID']}:${row['视频ID']}`;
    if (videoIds.has(identity)) throw new Error(`Duplicate product/video pair: ${identity}`);
    videoIds.add(identity);
    const url = new URL(row['视频链接']);
    if (url.protocol !== 'https:' || url.hostname !== 'www.douyin.com' || url.pathname !== `/video/${row['视频ID']}`) throw new Error(`Video URL/ID mismatch: ${identity}`);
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
        sourceVideoId: row['视频ID'], sourceProductId: row['商品ID'], sourceUrl: url.href,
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
        copyrightStatus: 'unknown', copyrightHint: '仅采集原视频链接，下载与使用前需确认授权。',
        rawCsv: row, titleMissing: !row['视频标题'],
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
      videoId: video.sourceVideoId, videoTitle: video.title, videoUrl: video.metadata.sourceUrl,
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

export async function importBuyinCsv(options: { productsFile: string; videosFile: string; workspaceId: string; backupDirectory: string; dataPeriod: CsvDataPeriod; dryRun?: boolean; replace?: boolean }) {
  const dataPeriod = csvPeriod(options.dataPeriod);
  const [productsCsv, videosCsv] = await Promise.all([readFile(options.productsFile, 'utf8'), readFile(options.videosFile, 'utf8')]);
  const plan = buildCsvCollection(readCollectedCsv(productsCsv), readCollectedCsv(videosCsv), options.workspaceId, undefined, dataPeriod);
  const collectionBatchId = createHash('sha256').update(dataPeriod).update('\0').update(productsCsv).update('\0').update(videosCsv).digest('hex');
  for (const entry of [...plan.items, ...plan.videos]) Object.assign(entry.metadata, { collectionBatchId, collectionSourceFiles: { products: options.productsFile, videos: options.videosFile } });
  for (const item of plan.items) item.metadata.csvPeriods = { [dataPeriod]: productPeriodSnapshot(item) };
  for (const video of plan.videos) Object.assign(video.metadata, { csvPeriods: { [dataPeriod]: videoPeriodSnapshot(video) } });
  const summary = { dataPeriod, collectionBatchId, products: plan.items.length, videos: plan.videos.length, categories: plan.categories, productsWithoutVideos: plan.productsWithoutVideos };
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`creator-import:${options.workspaceId}`]);
    const workspace = await client.query('SELECT name FROM workspaces WHERE id=$1', [options.workspaceId]);
    if (!workspace.rowCount) throw new Error('Workspace not found');
    if (options.dryRun) return { dryRun: true, workspace: workspace.rows[0].name, ...summary };
    const products = await client.query('SELECT * FROM products WHERE workspace_id=$1 ORDER BY id FOR UPDATE', [options.workspaceId]);
    const videos = await client.query('SELECT * FROM video_materials WHERE workspace_id=$1 ORDER BY id FOR UPDATE', [options.workspaceId]);
    const metrics = await client.query('SELECT * FROM product_metrics WHERE workspace_id=$1 ORDER BY id', [options.workspaceId]);
    const settings = await client.query("SELECT * FROM workspace_settings WHERE workspace_id=$1 AND section='data-sources' FOR UPDATE", [options.workspaceId]);
    const backupPath = join(options.backupDirectory, `buyin-csv-${Date.now()}.json`);
    await mkdir(options.backupDirectory, { recursive: true });
    await writeFile(backupPath, JSON.stringify({ workspaceId: options.workspaceId, products: products.rows, videos: videos.rows, productMetrics: metrics.rows, settings: settings.rows,
      sources: [{ name: basename(options.productsFile), sha256: createHash('sha256').update(productsCsv).digest('hex'), content: productsCsv }, { name: basename(options.videosFile), sha256: createHash('sha256').update(videosCsv).digest('hex'), content: videosCsv }] }, null, 2), { flag: 'wx' });
    if (options.replace) {
      await client.query("UPDATE products SET status='archived',updated_at=now() WHERE workspace_id=$1 AND external_platform='doubao_search' AND status='active' AND (metadata->>'importedFrom'='final_products.json' OR metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1')) AND COALESCE(metadata->>'selectionMode','creator')='creator'", [options.workspaceId]);
      await client.query("UPDATE video_materials SET metadata=metadata || jsonb_build_object('archivedAt',now()),updated_at=now() WHERE workspace_id=$1 AND metadata->>'collectionFormat'=$2 AND asset_id IS NULL", [options.workspaceId, CSV_COLLECTION_FORMAT]);
    }
    const productIds = new Map<string, string>();
    for (const item of plan.items) productIds.set(String(item.metadata.productId), await upsertProduct(client, options.workspaceId, item));
    for (const video of plan.videos) {
      await client.query(`INSERT INTO video_materials(workspace_id,product_id,title,source_platform,creator_name,views,conversion_rate,duration_seconds,metadata,review_status)
        VALUES($1,$2,$3,'抖音',$4,$5,$6,$7,$8::jsonb,'pending')
        ON CONFLICT (workspace_id,product_id,(metadata->>'sourceVideoId')) WHERE metadata->>'collectionFormat'='buyin-csv-v1'
        DO UPDATE SET title=EXCLUDED.title,creator_name=EXCLUDED.creator_name,views=EXCLUDED.views,conversion_rate=EXCLUDED.conversion_rate,
          duration_seconds=EXCLUDED.duration_seconds,metadata=((video_materials.metadata ||
            (EXCLUDED.metadata - ARRAY['downloadStatus','mediaValidated','copyrightStatus','copyrightHint'] -
              CASE WHEN NULLIF(video_materials.metadata->>'coverAssetId','') IS NOT NULL
              THEN ARRAY['coverUrl'] ELSE ARRAY[]::text[] END))-'archivedAt') ||
          jsonb_build_object('csvPeriods',COALESCE(video_materials.metadata->'csvPeriods','{}'::jsonb) || (EXCLUDED.metadata->'csvPeriods')) ||
          CASE WHEN video_materials.asset_id IS NOT NULL AND video_materials.metadata->>'mediaValidated'='true'
          THEN jsonb_build_object('mediaValidated',true,'downloadStatus','downloaded') ELSE '{}'::jsonb END,updated_at=now()`,
      [options.workspaceId, productIds.get(video.productSourceId), video.title, video.creatorName, video.views, video.conversionRate ?? 0, Math.round(video.durationSeconds), JSON.stringify(video.metadata)]);
    }
    await client.query(`INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'data-sources',$2::jsonb)
      ON CONFLICT(workspace_id,section) DO UPDATE SET values=workspace_settings.values || EXCLUDED.values,updated_at=now()`,
    [options.workspaceId, JSON.stringify({ legacyVideoCatalogueEnabled: false, buyinCsvImportedAt: new Date().toISOString(), buyinCsvProducts: plan.items.length, buyinCsvVideos: plan.videos.length })]);
    return { dryRun: false, workspace: workspace.rows[0].name, ...summary, backupPath };
  });
}
