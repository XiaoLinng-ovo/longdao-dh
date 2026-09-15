import type { Job } from 'bullmq';
import { isDatabaseConfigured, withTransaction } from '../infrastructure/postgres.js';
import { getPlatformAdapter } from '../infrastructure/platform-adapters/index.js';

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
    const adapter = getPlatformAdapter(platformCode);
    const materials = await adapter.syncMaterials();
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
        const asset = await client.query(
          `INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata)
           VALUES($1,'s3','longdao-materials',$2,'video','video/mp4',0,'pending',jsonb_build_object('externalId',$3,'platform',$4))
           RETURNING id`,
          [workspaceId, `${platformCode}-${externalId}`, externalId, platformCode],
        );
        await client.query(
          `INSERT INTO video_materials(workspace_id,asset_id,title,source_platform,metadata)
           VALUES($1,$2,$3,$4,jsonb_build_object('externalId',$5,'platform',$4))`,
          [workspaceId, asset.rows[0].id, typeof material.title === 'string' ? material.title : externalId, platformCode, externalId],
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
