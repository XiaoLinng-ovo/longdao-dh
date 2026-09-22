import type { Job } from 'bullmq';
import { isDatabaseConfigured, withTransaction } from '../infrastructure/postgres.js';
import { getPlatformAdapterForWorkspace } from '../infrastructure/platform-adapters/index.js';
import { resolveDouyinMarketingRuntimeConfig } from '../modules/settings/api-credentials.js';

export type MaterialProcessingPayload = {
  workspaceId?: unknown;
  platformCode?: unknown;
  connectionId?: unknown;
};

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export async function processMaterialProcessingJob(job: Job<MaterialProcessingPayload>) {
  const workspaceId = nonEmptyString(job.data.workspaceId) ? job.data.workspaceId : undefined;
  const platformCode = nonEmptyString(job.data.platformCode) ? job.data.platformCode : 'douyin';

  if (!workspaceId) {
    return { action: 'invalid_payload' as const, reason: 'workspaceId is required' };
  }

  if (!isDatabaseConfigured()) {
    return { action: 'skipped' as const, workspaceId, reason: 'database not configured' };
  }

  await job.updateProgress(10);

  try {
    const adapter = await getPlatformAdapterForWorkspace(workspaceId, platformCode);
    const credentialConfig = platformCode === 'douyin'
      ? await resolveDouyinMarketingRuntimeConfig(workspaceId)
      : null;
    const materials = await adapter.syncMaterials(credentialConfig?.enabled ? {
      credentials: {
        baseUrl: credentialConfig.baseUrl,
        appId: credentialConfig.appId,
        secret: credentialConfig.secret,
        accessToken: credentialConfig.accessToken,
        advertiserId: credentialConfig.advertiserId,
        redirectUri: credentialConfig.redirectUri,
      },
    } : undefined);
    let imported = 0;
    let skipped = 0;

    for (const material of materials.materials) {
      const externalId = typeof material.externalId === 'string' ? material.externalId : null;
      if (!externalId) {
        skipped += 1;
        continue;
      }
      await withTransaction(async (client) => {
        const existing = await client.query(
          `SELECT 1 FROM video_materials WHERE workspace_id=$1 AND metadata->>'externalId'=$2`,
          [workspaceId, externalId],
        );
        if (existing.rowCount) {
          skipped += 1;
          return;
        }

        const productExternalId = typeof material.productExternalId === 'string' && material.productExternalId.trim()
          ? material.productExternalId.trim()
          : null;
        const productId = productExternalId
          ? (await client.query(
              `SELECT id FROM products WHERE workspace_id=$1 AND metadata->>'externalId'=$2 LIMIT 1`,
              [workspaceId, productExternalId],
            )).rows[0]?.id ?? null
          : null;

        const creatorName = typeof material.creatorName === 'string' ? material.creatorName.trim() : null;
        const creatorId = creatorName
          ? (await client.query(
              `INSERT INTO creators(workspace_id,external_id,display_name,platform,follower_count,metadata)
               VALUES($1,$2,$3,$4,$5,$6::jsonb)
               ON CONFLICT (workspace_id, external_id)
               DO UPDATE SET display_name=EXCLUDED.display_name, updated_at=now()
               RETURNING id`,
              [workspaceId, 'material-author:' + externalId, creatorName, platformCode, 0, JSON.stringify({ source: 'material-sync' })],
            )).rows[0].id
          : null;

        const viewCount = typeof material.views === 'number' && Number.isFinite(material.views) ? Math.max(0, Math.round(material.views)) : 0;
        const conversionRate = typeof material.conversionRate === 'number' && Number.isFinite(material.conversionRate) ? Math.max(0, material.conversionRate) : 0;
        const durationSeconds = typeof material.durationSeconds === 'number' && Number.isFinite(material.durationSeconds) ? Math.max(0, Math.round(material.durationSeconds)) : 0;
        const copyrightStatus = typeof material.copyrightStatus === 'string' && ['safe','review','risk','unknown'].includes(material.copyrightStatus)
          ? material.copyrightStatus
          : 'unknown';
        const copyrightHint = typeof material.copyrightHint === 'string' ? material.copyrightHint.trim() : '';
        const storageProvider = process.env.STORAGE_PROVIDER === 'minio' ? 'minio' : 's3';
        const bucket = process.env.STORAGE_BUCKET?.trim() || 'longdao-materials';
        // 平台素材同步只拿到元数据，对象需后续补齐；标记为占位避免被当作可用素材。
        const metadata = {
          externalId,
          requiresIngest: true,
          assetState: 'placeholder',
          platform: platformCode,
          productExternalId,
          creatorId,
          source: 'platform-sync',
          importedAt: new Date().toISOString(),
          score: typeof material.score === 'number' && Number.isFinite(material.score) ? Math.max(0, Math.min(100, Math.round(material.score))) : undefined,
          copyrightStatus,
          copyrightHint,
        };

        const asset = await client.query(
          `INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata)
           VALUES($1,$2,$3,$4,'video','video/mp4',0,'pending',$5::jsonb)
           RETURNING id`,
          [workspaceId, storageProvider, bucket, `platform-sync/${platformCode}-${externalId}`, JSON.stringify(metadata)],
        );
        await client.query(
          `INSERT INTO video_materials(workspace_id,asset_id,product_id,title,creator_name,source_platform,views,conversion_rate,duration_seconds,review_status,metadata)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10::jsonb)`,
          [workspaceId, asset.rows[0].id, productId, typeof material.title === 'string' ? material.title : externalId, creatorName, platformCode, viewCount, conversionRate, durationSeconds, JSON.stringify(metadata)],
        );
        imported += 1;
      });
    }

    await job.updateProgress(100);
    await job.log(`material processing imported ${imported} and skipped ${skipped} via ${platformCode}`);
    return { action: 'succeeded' as const, workspaceId, platformCode, imported, skipped };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await job.log(`material processing failed: ${reason}`);
    return { action: 'failed' as const, workspaceId, platformCode, reason };
  }
}
