import { createHash } from 'node:crypto';
import { isDatabaseConfigured, withTransaction } from '../../infrastructure/postgres.js';
import type { PoolClient } from 'pg';
import { insertOutboxEvent } from '../../infrastructure/outbox/index.js';
import { publishOutboxEvent } from '../../infrastructure/jobs/outbox.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../../infrastructure/outbox/events.js';
import type { ProductSelectionProduct } from './types.js';
import { catalogueProductMetadata } from './csv-periods.js';

/**
 * 把选品结果映射为平台数据库里的真实商品记录（products + product_metrics）。
 *
 * 背景：Mock / 巨量百应返回的是外部商品 ID（如 mock-product-1-1），
 * 而快照、生成任务、投流都依赖 products.id 这个 UUID。
 * 这里用 (workspace_id, external_platform, external_id) 做幂等 upsert，
 * 并把返回结果里的 id 替换为真实 UUID，同时保留 externalId 便于追溯。
 */

const PERIOD_DAYS = 30;

export type SelectionMaterializationStatus = 'completed' | 'partial_failure' | 'failed' | 'not_configured';

export type SelectionMaterializationFailure = {
  item: ProductSelectionProduct;
  errorCode: string;
  message: string;
  causeCode?: string;
};

export type SelectionMaterializationResult = {
  items: ProductSelectionProduct[];
  failures: SelectionMaterializationFailure[];
  status: SelectionMaterializationStatus;
  outboxError?: { errorCode: string; message: string };
};

export type SelectionMaterializationDependencies = {
  withTransaction?: <T>(callback: (client: PoolClient) => Promise<T>) => Promise<T>;
};

function toDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function periodRange(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end.getTime() - PERIOD_DAYS * 24 * 60 * 60 * 1000);
  return { start: toDateOnly(start), end: toDateOnly(end) };
}

function externalPlatformOf(item: ProductSelectionProduct): string {
  return item.source;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): { code: string; causeCode?: string } {
  if (error && typeof error === 'object' && 'code' in error) {
    const causeCode = (error as { code?: unknown }).code;
    if (typeof causeCode === 'string' && causeCode.length > 0) {
      return { code: 'PRODUCT_MATERIALIZATION_FAILED', causeCode };
    }
  }
  return { code: 'PRODUCT_MATERIALIZATION_FAILED' };
}

export async function upsertProduct(
  client: PoolClient,
  workspaceId: string,
  item: ProductSelectionProduct,
): Promise<string> {
  const externalPlatform = externalPlatformOf(item);
  const metadata = {
    ...catalogueProductMetadata(item.metadata),
    source: item.source,
    industry: item.industry,
    categoryIds: item.categoryIds,
    imageUrl: item.imageUrl,
    rank: item.metadata.sourceRank ?? item.rank,
    tags: item.tags,
    externalId: item.id,
    price: item.price,
    gmv: item.gmv,
    sales: item.sales,
    commissionRate: item.commissionRate,
    settlement: item.settlement,
    conversionRate: item.conversionRate,
    growth: item.growth,
    roi: item.roi,
    score: item.score,
  };

  const result = await client.query<{ id: string }>(
    `INSERT INTO products (workspace_id, external_platform, external_id, title, category_path, metadata, status)
     VALUES ($1, $2, $3, $4, $5::text[], $6::jsonb, 'active')
     ON CONFLICT (workspace_id, external_platform, external_id)
     DO UPDATE SET title = EXCLUDED.title,
                   category_path = EXCLUDED.category_path,
                   metadata = (products.metadata - 'collectionRetainedForReference') || EXCLUDED.metadata ||
                     CASE WHEN EXCLUDED.metadata ? 'csvPeriods' THEN jsonb_build_object('csvPeriods',
                       COALESCE(products.metadata->'csvPeriods','{}'::jsonb) || (EXCLUDED.metadata->'csvPeriods')) ELSE '{}'::jsonb END,
                   status = 'active',
                   updated_at = now()
     RETURNING id`,
    [workspaceId, externalPlatform, item.id, item.title, item.categoryPath, JSON.stringify(metadata)],
  );

  const productId = result.rows[0].id;
  const { start, end } = periodRange();
  await client.query(
    `INSERT INTO product_metrics (workspace_id, product_id, period_start, period_end, metrics)
     VALUES ($1, $2, $3::date, $4::date, $5::jsonb)
     ON CONFLICT (product_id, period_start, period_end)
     DO UPDATE SET metrics = EXCLUDED.metrics`,
    [
      workspaceId,
      productId,
      start,
      end,
      JSON.stringify({
        ...item.metrics,
        price: item.price,
        gmv: item.gmv,
        sales: item.sales,
        commissionRate: item.commissionRate,
        settlement: item.settlement,
        conversionRate: item.conversionRate,
        growth: item.growth,
        roi: item.roi,
        score: item.score,
        dataPeriod: item.metadata?.dataPeriod ?? '近30天',
      }),
    ],
  );

  return productId;
}

/**
 * 批量把选品结果映射到数据库，返回带真实 UUID 的商品列表。
 *
 * 每个商品使用独立事务：单条失败不会让后续商品复用已中止的事务连接，
 * 也不会把外部 ID 伪装成已物化的 products.id。成功项在返回前一定已经提交，
 * 失败项只出现在 failures 中并保留原始外部商品。
 */
export async function materializeSelectionProducts(
  workspaceId: string,
  items: ProductSelectionProduct[],
  dependencies: SelectionMaterializationDependencies = {},
): Promise<SelectionMaterializationResult> {
  const runInTransaction = dependencies.withTransaction ?? withTransaction;
  if (!isDatabaseConfigured()) {
    return { items, failures: [], status: 'not_configured' };
  }
  if (items.length === 0) {
    return { items: [], failures: [], status: 'completed' };
  }

  const materialized: ProductSelectionProduct[] = [];
  const failures: SelectionMaterializationFailure[] = [];

  for (const item of items) {
    try {
      const productId = await runInTransaction(async (client) => {
        // Reading a period snapshot must not overwrite the latest CSV source record.
        if (item.metadata.collectionFormat === 'buyin-csv-v1' && !item.metadata.sharedCatalogueWorkspaceId) {
          const existing = await client.query<{ id: string }>(
            `SELECT id FROM products WHERE workspace_id=$1 AND external_platform=$2 AND external_id=$3
              AND metadata->>'collectionFormat'='buyin-csv-v1' AND status='active'`,
            [workspaceId, externalPlatformOf(item), item.id],
          );
          if (existing.rows[0]) return existing.rows[0].id;
        }
        return upsertProduct(client, workspaceId, item);
      });
      materialized.push({ ...item, id: productId, workspaceId });
    } catch (error) {
      const { code, causeCode } = errorCode(error);
      failures.push({
        item,
        errorCode: code,
        message: errorMessage(error),
        ...(causeCode ? { causeCode } : {}),
      });
    }
  }

  let outboxError: SelectionMaterializationResult['outboxError'];
  if (materialized.length > 0) {
    const productIds = materialized.map((item) => item.id);
    try {
      const event = await runInTransaction((client) => insertOutboxEvent(client, {
        workspaceId,
        topic: outboxTopics.productSelection,
        eventType: outboxEventTypes.selectionMaterialized,
        idempotencyKey: outboxIdempotencyKey(
          'selection.materialized',
          workspaceId,
          new Date().toISOString().slice(0, 13),
          createHash('sha256').update([...productIds].sort().join(','), 'utf8').digest('hex'),
        ),
        payload: {
          source: items[0]?.source ?? 'unknown',
          productCount: materialized.length,
          productIds,
          failureCount: failures.length,
        },
      }));
      await publishOutboxEvent(event);
    } catch (error) {
      const { code, causeCode } = errorCode(error);
      outboxError = {
        errorCode: code,
        message: errorMessage(error),
        ...(causeCode ? { causeCode } : {}),
      };
      console.error('[product-selection] failed to enqueue materialization event', outboxError);
    }
  }

  const status: SelectionMaterializationStatus = failures.length === 0
    ? 'completed'
    : materialized.length > 0
      ? 'partial_failure'
      : 'failed';

  return {
    items: materialized,
    failures,
    status,
    ...(outboxError ? { outboxError } : {}),
  };
}
