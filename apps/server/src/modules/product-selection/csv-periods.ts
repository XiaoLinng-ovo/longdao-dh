import type { ProductSelectionProduct } from './types.js';

export type CsvDataPeriod = '近7天' | '近30天';
type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};

/** Private briefs and cached asset IDs are workspace data, never catalogue or period data. */
export function catalogueProductMetadata(input: Json): Json {
  const { fissionProductBrief: _, mainImageCache: _cache, ...metadata } = input;
  if (metadata.csvPeriods && typeof metadata.csvPeriods === 'object' && !Array.isArray(metadata.csvPeriods)) {
    metadata.csvPeriods = Object.fromEntries(Object.entries(object(metadata.csvPeriods)).map(([period, snapshot]) => {
      const data = object(snapshot);
      const fields = object(data.metadata);
      if (!Object.hasOwn(fields, 'fissionProductBrief') && !Object.hasOwn(fields, 'mainImageCache')) return [period, snapshot];
      const { fissionProductBrief: _, mainImageCache: _cache, ...publicFields } = fields;
      return [period, { ...data, metadata: publicFields }];
    }));
  }
  return metadata;
}

export function csvPeriod(value: unknown): CsvDataPeriod {
  if (value !== '近7天' && value !== '近30天') throw new Error('CSV import requires an explicit period: 近7天 or 近30天');
  return value;
}

export function productPeriodSnapshot(item: ProductSelectionProduct) {
  const { csvPeriods: _, ...metadata } = catalogueProductMetadata(item.metadata);
  const metrics = { ...item.metrics, price: item.price, gmv: item.gmv, sales: item.sales,
    commissionRate: item.commissionRate, settlement: item.settlement, conversionRate: item.conversionRate,
    growth: item.growth, roi: item.roi, score: item.score };
  return { title: item.title, metrics, metadata: { ...metadata, ...metrics,
    industry: item.industry, imageUrl: item.imageUrl, rank: item.rank, tags: item.tags } };
}

type ProductRow = { title: string; metadata: Json; metrics: Json };
/** Project source statistics before scoring, filtering or materialization. IDs and shared media stay stable. */
export function projectCsvProduct<T extends ProductRow>(row: T, period?: string): T | null {
  if (!period || period === '\u5168\u90e8\u5468\u671f' || row.metadata.collectionFormat !== 'buyin-csv-v1') return row;
  const snapshot = object(object(row.metadata.csvPeriods)[period]);
  if (!Object.keys(snapshot).length) return row.metadata.dataPeriod === period && !row.metadata.csvPeriods ? row : null;
  return { ...row, title: String(snapshot.title ?? row.title), metrics: object(snapshot.metrics),
    metadata: { ...row.metadata, collectionRunId: null, collectionBatchAt: null, ...object(snapshot.metadata), csvPeriods: row.metadata.csvPeriods } };
}

// Only collected values belong to a period. Download, review and authorization state belong to shared media.
const videoFields = [
  'collectionFormat', 'importedFrom', 'importedAt', 'dataPeriod', 'collectionPeriodDays',
  'collectionBatchId', 'collectionRunId', 'collectionBatchAt', 'collectionSourceFiles', 'sourceVideoId', 'sourceProductId',
  'productName', 'productUrl', 'categoryPath', 'coverUrl', 'creatorLevelRaw', 'creatorFollowers',
  'creatorRegion', 'publishedAt', 'likes', 'comments', 'shares', 'salesCountRaw',
  'settlementAmountRaw', 'conversionRateRaw', 'conversionRateExact', 'clickThroughRate',
  'durationSecondsExact', 'creatorLevel', 'collectionMethod', 'rawCsv', 'titleMissing',
];
type VideoRow = { title: string; creatorName: string | null; views: number; conversionRate: number; durationSeconds: number; metadata: unknown };
export function videoPeriodSnapshot(video: { title: string; creatorName: string | null; views: number; conversionRate: number | null; durationSeconds: number; metadata: Json }) {
  return { title: video.title, creatorName: video.creatorName, views: video.views,
    conversionRate: video.conversionRate ?? 0, durationSeconds: Math.round(video.durationSeconds),
    metadata: Object.fromEntries(videoFields.filter(key => key in video.metadata).map(key => [key, video.metadata[key]])) };
}
export function projectCsvVideo<T extends VideoRow>(row: T, period?: string): T | null {
  const metadata = object(row.metadata);
  if (!period || period === '\u5168\u90e8\u5468\u671f' || metadata.collectionFormat !== 'buyin-csv-v1') return row;
  const snapshot = object(object(metadata.csvPeriods)[period]);
  if (!Object.keys(snapshot).length) return metadata.dataPeriod === period && !metadata.csvPeriods ? row : null;
  return { ...row, title: String(snapshot.title), creatorName: snapshot.creatorName as string | null,
    views: Number(snapshot.views), conversionRate: Number(snapshot.conversionRate), durationSeconds: Number(snapshot.durationSeconds),
    metadata: { ...metadata, collectionRunId: null, collectionBatchAt: null, ...object(snapshot.metadata), csvPeriods: metadata.csvPeriods } };
}
