import type { PoolClient } from 'pg';
import type { PlatformMetricsResult, SyncMaterialsResult, SyncProductsResult } from '../infrastructure/platform-adapters/types.js';

/**
 * 平台连接的同步明细落库。
 *
 * 设计文档要求第三方平台同步必须进入平台自己的标准模型，而不是只把计数写进
 * platform_connections.metadata。这里把 Adapter 返回的产品、短视频素材和账户
 * 指标分别落到 products / video_materials / platform_metrics，并复用
 * (workspace_id, external_platform, external_id) 的幂等语义。
 */

export type MaterializePlatformSyncInput = {
  workspaceId: string;
  connectionId: string;
  platformCode: string;
  products: SyncProductsResult;
  materials: SyncMaterialsResult;
  metrics: PlatformMetricsResult;
};

export type MaterializeBucketResult = {
  received: number;
  imported: number;
  updated: number;
  skipped: number;
  reason?: string;
};

export type MaterializePlatformSyncResult = {
  products: MaterializeBucketResult;
  materials: MaterializeBucketResult;
  metrics: MaterializeBucketResult & { metrics: Record<string, unknown>; periodStart: string; periodEnd: string };
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function numeric(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bucketResult(received: number): MaterializeBucketResult {
  return { received, imported: 0, updated: 0, skipped: 0 };
}

async function materializeProducts(
  client: PoolClient,
  workspaceId: string,
  platformCode: string,
  products: SyncProductsResult,
): Promise<MaterializeBucketResult> {
  const result = bucketResult(products.products.length);
  const list = products.products.length ? products.products : [];
  for (const raw of list) {
    const item = asRecord(raw);
    const externalId = text(item.externalId ?? item.external_id ?? item.id ?? item.productId ?? item.product_id);
    const title = text(item.title ?? item.name ?? item.productName ?? item.product_name);
    if (!externalId || !title) {
      result.skipped += 1;
      continue;
    }
    const categoryPath = Array.isArray(item.categoryPath)
      ? item.categoryPath.map(String)
      : Array.isArray(item.category_path)
        ? item.category_path.map(String)
        : [];
    const metadata = {
      source: 'platform-sync',
      platformCode,
      externalId,
      price: numeric(item.price),
      status: text(item.status) ?? 'active',
      importedAt: new Date().toISOString(),
    };
    const upserted = await client.query<{ id: string; inserted: boolean }>(
      `INSERT INTO products (workspace_id, external_platform, external_id, title, category_path, metadata, status)
       VALUES ($1, $2, $3, $4, $5::text[], $6::jsonb, 'active')
       ON CONFLICT (workspace_id, external_platform, external_id)
       DO UPDATE SET title = EXCLUDED.title,
                     category_path = EXCLUDED.category_path,
                     metadata = products.metadata || EXCLUDED.metadata,
                     status = 'active',
                     updated_at = now()
       RETURNING id, (xmax = 0) AS inserted`,
      [workspaceId, platformCode, externalId, title, categoryPath, JSON.stringify(metadata)],
    );
    if (upserted.rows[0]?.inserted) result.imported += 1;
    else result.updated += 1;
  }
  return result;
}

async function materializeMaterials(
  client: PoolClient,
  workspaceId: string,
  connectionId: string,
  platformCode: string,
  materials: SyncMaterialsResult,
): Promise<MaterializeBucketResult> {
  const result = bucketResult(materials.materials.length);
  for (const raw of materials.materials) {
    const material = asRecord(raw);
    const externalId = text(material.externalId ?? material.external_id ?? material.id);
    if (!externalId) {
      result.skipped += 1;
      continue;
    }

    const existing = await client.query<{ id: string }>(
      `SELECT vm.id FROM video_materials vm
        WHERE vm.workspace_id=$1 AND vm.source_platform=$2 AND vm.metadata->>'externalId'=$3
        LIMIT 1`,
      [workspaceId, platformCode, externalId],
    );
    if (existing.rows[0]) {
      result.skipped += 1;
      continue;
    }

    const productExternalId = text(material.productExternalId ?? material.product_external_id);
    const productId = productExternalId
      ? (await client.query<{ id: string }>(
          `SELECT id FROM products WHERE workspace_id=$1 AND external_platform=$2 AND external_id=$3 LIMIT 1`,
          [workspaceId, platformCode, productExternalId],
        )).rows[0]?.id ?? null
      : null;

    const creatorName = text(material.creatorName ?? material.creator_name);
    const creatorExternalId = creatorName ? `material-author:${externalId}` : null;
    const creatorId = creatorName && creatorExternalId
      ? (await client.query<{ id: string }>(
          `INSERT INTO creators(workspace_id, external_id, display_name, platform, follower_count, metadata)
           VALUES($1,$2,$3,$4,$5,$6::jsonb)
           ON CONFLICT (workspace_id, platform, external_id)
           DO UPDATE SET display_name=EXCLUDED.display_name, updated_at=now()
           RETURNING id`,
          [workspaceId, creatorExternalId, creatorName, platformCode, numeric(material.followerCount, 0), JSON.stringify({ source: 'platform-sync' })],
        )).rows[0]?.id ?? null
      : null;

    const viewCount = Math.max(0, Math.round(numeric(material.views)));
    const conversionRate = Math.max(0, numeric(material.conversionRate));
    const durationSeconds = Math.max(0, Math.round(numeric(material.durationSeconds)));
    const copyrightStatusRaw = text(material.copyrightStatus);
    const copyrightStatus = copyrightStatusRaw && ['safe', 'review', 'risk', 'unknown'].includes(copyrightStatusRaw)
      ? copyrightStatusRaw
      : 'unknown';
    // 平台同步只拿到元数据，真实视频对象尚未拉取；这里写入占位资产，
    // 明确标记 requiresIngest，禁止在素材审核/生成/投流中被当作可用素材。
    const metadata = {
      externalId,
      platform: platformCode,
      requiresIngest: true,
      productExternalId,
      creatorId,
      source: 'platform-sync',
      importedAt: new Date().toISOString(),
      score: Math.max(0, Math.min(100, Math.round(numeric(material.score)))),
      copyrightStatus,
      copyrightHint: text(material.copyrightHint) ?? '',
    };

    const storageProvider = process.env.STORAGE_PROVIDER === 'minio' ? 'minio' : 's3';
    const bucket = process.env.STORAGE_BUCKET?.trim() || 'longdao-materials';
    const asset = await client.query<{ id: string }>(
      `INSERT INTO assets(workspace_id, storage_provider, bucket, object_key, asset_type, mime_type, byte_size, status, metadata)
       VALUES($1,$2,$3,$4,'video','video/mp4',0,'pending',$5::jsonb)
       RETURNING id`,
      [workspaceId, storageProvider, bucket, `platform-sync/${connectionId}/${externalId}`, JSON.stringify({ ...metadata, assetState: 'placeholder' })],
    );
    await client.query(
      `INSERT INTO video_materials(workspace_id, asset_id, product_id, title, creator_name, source_platform, views, conversion_rate, duration_seconds, review_status, metadata)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10::jsonb)`,
      [
        workspaceId,
        asset.rows[0].id,
        productId,
        text(material.title) ?? externalId,
        creatorName,
        platformCode,
        viewCount,
        conversionRate,
        durationSeconds,
        JSON.stringify(metadata),
      ],
    );
    result.imported += 1;
  }
  return result;
}

async function materializeMetrics(
  client: PoolClient,
  workspaceId: string,
  connectionId: string,
  platformCode: string,
  metrics: PlatformMetricsResult,
): Promise<MaterializeBucketResult & { metrics: Record<string, unknown>; periodStart: string; periodEnd: string }> {
  const rows = Object.entries(asRecord(metrics.metrics));
  const result = bucketResult(rows.length);
  const periodStart = text(metrics.periodStart) ?? new Date().toISOString().slice(0, 10);
  const periodEnd = text(metrics.periodEnd) ?? periodStart;
  await client.query(
    `INSERT INTO platform_metrics(workspace_id, connection_id, platform_code, period_start, period_end, metrics, source, captured_at)
     VALUES($1,$2,$3,$4::date,$5::date,$6::jsonb,'platform-sync',now())
     ON CONFLICT (connection_id, period_start, period_end)
     DO UPDATE SET metrics=EXCLUDED.metrics, platform_code=EXCLUDED.platform_code, source=EXCLUDED.source, captured_at=now()`,
    [workspaceId, connectionId, platformCode, periodStart, periodEnd, JSON.stringify(asRecord(metrics.metrics))],
  );
  result.imported = 1;
  return { ...result, metrics: asRecord(metrics.metrics), periodStart, periodEnd };
}

/** 在调用方的事务内落库全部同步明细；任何一步失败都会回滚整个事务。 */
export async function materializePlatformSync(
  client: PoolClient,
  input: MaterializePlatformSyncInput,
): Promise<MaterializePlatformSyncResult> {
  const products = await materializeProducts(client, input.workspaceId, input.platformCode, input.products);
  const materials = await materializeMaterials(client, input.workspaceId, input.connectionId, input.platformCode, input.materials);
  const metrics = await materializeMetrics(client, input.workspaceId, input.connectionId, input.platformCode, input.metrics);
  return { products, materials, metrics };
}
