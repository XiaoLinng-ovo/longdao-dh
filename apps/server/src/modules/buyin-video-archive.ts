import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { platformWorkspaceUser } from '../infrastructure/http.js';
import { ok } from '../types.js';
import type { DownloadJob } from './video-download-service.js';

export const ARCHIVE_PURPOSE = 'buyin-auto-archive';
export const archiveWorkerState = {online: false, state: 'offline', detail: '原视频后台服务尚未启动'};
type Source = { id: string; productId: string; sourceUrl: string; mediaUrl: string | null; title: string };

/** Called inside the product transaction: no browser, storage or network I/O. */
export async function enqueueBuyinVideoArchive(client: PoolClient, workspaceId: string, actorId: string,
  productSourceId?: string, limit = 200) {
  // One queue entry per collected row, including concurrent deliveries/backfills.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`buyin-video-archive:${workspaceId}`]);
  const sources = await client.query<Source>(`SELECT v.id,v.product_id AS "productId",v.title,
      COALESCE(NULLIF(v.metadata->>'sourceUrl',''),'https://www.douyin.com/video/'||(v.metadata->>'sourceVideoId')) AS "sourceUrl",
      NULLIF(v.metadata->>'mediaUrl','') AS "mediaUrl"
    FROM video_materials v JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
    LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
    WHERE v.workspace_id=$1 AND v.metadata->>'collectionFormat'='buyin-csv-v1'
      AND v.metadata->>'archivedAt' IS NULL AND p.status='active'
      AND ($2::text IS NULL OR v.metadata->>'sourceProductId'=$2)
      AND NOT (a.id IS NOT NULL AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0 AND a.mime_type LIKE 'video/%')
      AND v.metadata->>'sourceVideoId' ~ '^[0-9]{10,25}$'
      AND NOT EXISTS (SELECT 1 FROM video_download_jobs dead WHERE dead.workspace_id=v.workspace_id
        AND dead.source_id=v.id::text AND dead.source_metadata->>'sourceUnavailable'='true')
      AND NOT EXISTS (SELECT 1 FROM video_download_jobs j JOIN video_download_batches b ON b.id=j.batch_id
        WHERE j.workspace_id=v.workspace_id AND j.source_id=v.id::text AND j.status<>'cancelled'
          AND (b.selection->>'purpose'='buyin-auto-archive' OR j.status<>'failed'))
    ORDER BY v.id LIMIT $3 FOR UPDATE OF v`, [workspaceId, productSourceId ?? null, limit]);
  if (!sources.rows.length) return 0;
  const batch = await client.query<{id: string}>(`INSERT INTO video_download_batches(workspace_id,created_by,request_key,selection)
    VALUES($1,$2,$3,$4::jsonb) RETURNING id`, [workspaceId, actorId, randomUUID(), JSON.stringify({purpose: ARCHIVE_PURPOSE})]);
  for (const [ordinal, source] of sources.rows.entries()) {
    const mediaUrl = source.mediaUrl?.trim();
    const direct = Boolean(mediaUrl && /^https:\/\//.test(mediaUrl) && /(?:^|\.)(?:zjcdn\.com|douyinvod\.com|bytecdn\.cn|byteimg\.com)$/i.test(new URL(mediaUrl).hostname));
    await client.query(`INSERT INTO video_download_jobs(batch_id,workspace_id,ordinal,source_id,source_url,source_metadata,product_id,mode,status,download_url)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
    [batch.rows[0].id, workspaceId, ordinal, source.id, source.sourceUrl,
      JSON.stringify({...source, attachToSource: true, autoArchive: true, ...(direct ? {mediaUrl} : {})}), source.productId,
      direct ? 'direct' : 'browser', direct ? 'queued' : 'awaiting_rpa', direct ? mediaUrl : null]);
    await client.query(`UPDATE video_materials SET metadata=metadata || '{"downloadStatus":"queued","mediaValidated":false}'::jsonb,
      updated_at=now() WHERE workspace_id=$1 AND id=$2`, [workspaceId, source.id]);
  }
  return sources.rows.length;
}

export async function claimBuyinArchiveJob(workspaceId: string, actorId: string): Promise<DownloadJob | undefined> {
  return withTransaction(async client => {
    const authorized = await client.query(`SELECT 1 FROM platform_administrators pa
      JOIN memberships m ON m.user_id=pa.user_id JOIN users u ON u.id=pa.user_id
      JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id
      LEFT JOIN user_access_policies p ON p.user_id=u.id
      WHERE pa.user_id=$1 AND m.workspace_id=$2 AND m.status='active'
        AND o.status='active' AND u.lifecycle_status='active' AND COALESCE(p.status,'active')='active'
        AND COALESCE(p.can_use_platform,true)`, [actorId, workspaceId]);
    if (!authorized.rowCount) return;
    // Recover interrupted leases without requiring a page visit. Attempts are bounded across restarts.
    await client.query(`UPDATE video_download_jobs j SET status=CASE WHEN attempts<3 THEN 'awaiting_rpa' ELSE 'failed' END,
      lease_token=NULL,lease_until=NULL,error_message='下载执行中断或超时',updated_at=now()
      FROM video_download_batches b WHERE b.id=j.batch_id AND b.workspace_id=$1
        AND b.selection->>'purpose'=$2 AND j.status IN ('downloading','uploading','verifying','failed')
        AND j.lease_token IS NOT NULL AND j.lease_until<now()`,
    [workspaceId, ARCHIVE_PURPOSE]);
    const found = await client.query<DownloadJob>(`SELECT j.id,j.batch_id AS "batchId",j.workspace_id AS "workspaceId",
      j.source_id AS "sourceId",j.source_url AS "sourceUrl",j.product_id AS "productId",j.source_metadata AS "sourceMetadata",
      j.source_metadata->>'title' AS title,j.attempts,j.mode,j.status,j.download_url AS "downloadUrl"
      FROM video_download_jobs j JOIN video_download_batches b ON b.id=j.batch_id
      WHERE b.workspace_id=$1 AND b.selection->>'purpose'=$2
        AND b.selection->>'pausedAt' IS NULL AND j.status IN ('queued','awaiting_rpa') AND j.attempts<3
        AND (j.status='queued' OR j.updated_at<=now()-interval '8 seconds')
      ORDER BY CASE WHEN j.mode='direct' THEN 0 ELSE 1 END,j.created_at,j.ordinal FOR UPDATE OF j SKIP LOCKED LIMIT 1`, [workspaceId, ARCHIVE_PURPOSE]);
    const job = found.rows[0];
    if (!job) return;
    const leaseToken = randomUUID();
    await client.query(`UPDATE video_download_jobs SET status='downloading',attempts=attempts+1,lease_token=$2,
      lease_until=now()+interval '15 minutes',error_message=NULL,updated_at=now() WHERE id=$1`, [job.id, leaseToken]);
    return {...job, leaseToken, attempts: job.attempts + 1, status: 'downloading'};
  });
}

export async function releaseBuyinArchiveJob(job: DownloadJob, needsLogin: boolean, message?: string, preserveAttempt = false) {
  // Failed automatic ingestion retains its token until this fenced handoff.
  const safeMessage = (message ?? '原视频下载或入库失败').replace(/https?:\/\/[^\s）)]+/gi, '[媒体地址已隐藏]').slice(0, 500);
  await withTransaction(async client => {
    const updated = await client.query<{status: string}>(`UPDATE video_download_jobs SET status=CASE WHEN $4 OR attempts<3 THEN 'awaiting_rpa' ELSE 'failed' END,
      attempts=CASE WHEN $4 THEN GREATEST(0,attempts-1) ELSE attempts END,
      lease_token=NULL,lease_until=NULL,error_message=$5,updated_at=now()
      WHERE id=$1 AND attempts=$3 AND lease_token=$2 AND status IN ('downloading','uploading','verifying','failed') RETURNING status`,
    [job.id, job.leaseToken, job.attempts, needsLogin || preserveAttempt, needsLogin ? '需要在原视频登录入口完成登录或验证' : safeMessage]);
    if (updated.rowCount) await client.query(`UPDATE video_materials SET metadata=metadata || jsonb_build_object('downloadStatus',$3::text),updated_at=now()
      WHERE workspace_id=$1 AND id::text=$2 AND asset_id IS NULL`,
    [job.workspaceId, job.sourceId, updated.rows[0].status === 'failed' ? 'failed' : 'queued']);
  });
}

/** A fenced terminal skip hides the source, but preserves references from past creations. */
export async function skipUnavailableBuyinArchiveJob(job: DownloadJob) {
  return withTransaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`creator-import:${job.workspaceId}`]);
    const current = await client.query(`UPDATE video_download_jobs SET status='cancelled',lease_token=NULL,lease_until=NULL,
      error_message='原视频已删除或不存在，已自动跳过',
      source_metadata=source_metadata||'{"sourceUnavailable":true}'::jsonb,updated_at=now()
      WHERE id=$1 AND workspace_id=$2 AND attempts=$3 AND lease_token=$4 AND status='downloading'
      RETURNING id`, [job.id,job.workspaceId,job.attempts,job.leaseToken]);
    if (!current.rowCount) return false;
    const source = await client.query<{id:string;coverId:string|null}>(`SELECT v.id,v.metadata->>'coverAssetId' AS "coverId"
      FROM video_materials v LEFT JOIN assets a ON a.id=v.asset_id
      WHERE v.workspace_id=$1 AND v.id::text=$2 AND v.product_id=$3
        AND v.metadata->>'collectionFormat'='buyin-csv-v1' AND v.metadata->>'sourceUrl'=$4
        AND NOT (a.id IS NOT NULL AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0)
      FOR UPDATE OF v`, [job.workspaceId,job.sourceId,job.productId,job.sourceUrl]);
    for (const row of source.rows) {
      await client.query(`UPDATE video_materials SET metadata=(metadata-ARRAY['coverAssetId','coverUrl','coverSource',
        'coverCacheStatus','csvPeriods'])||jsonb_build_object('archivedAt',now()::text,'sourceUnavailable',true,
        'archiveReason','source_unavailable','downloadStatus','failed'),updated_at=now() WHERE id=$1`, [row.id]);
      await client.query('SAVEPOINT remove_unavailable_source');
      try {
        await client.query(`DELETE FROM video_materials v WHERE v.id=$1 AND v.workspace_id=$2
          AND NOT EXISTS(SELECT 1 FROM resource_items r WHERE r.material_id=v.id)
          AND NOT EXISTS(SELECT 1 FROM generation_tasks t WHERE t.video_id=v.id
            OR position(v.id::text in COALESCE(t.input_snapshot::text,''))>0 OR position(v.id::text in t.parameters::text)>0)
          AND NOT EXISTS(SELECT 1 FROM campaigns c WHERE c.video_id=v.id)
          AND NOT EXISTS(SELECT 1 FROM workflows w WHERE w.video_id=v.id)
          AND NOT EXISTS(SELECT 1 FROM material_metrics m WHERE m.video_material_id=v.id)
          AND NOT EXISTS(SELECT 1 FROM attribution_records a WHERE a.video_material_id=v.id)
          AND NOT EXISTS(SELECT 1 FROM video_download_jobs j WHERE j.result_material_id=v.id)
          AND NOT EXISTS(SELECT 1 FROM fission_batch_items i WHERE i.source_video_id=v.id)`, [row.id,job.workspaceId]);
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT remove_unavailable_source');
        // New consumers may add foreign keys: retain their hidden source instead of blocking the queue.
        if ((error as {code?:string}).code !== '23503') throw error;
      }
      await client.query('RELEASE SAVEPOINT remove_unavailable_source');
      if (!row.coverId) continue;
      // Cached covers can be shared by other material cards or historical generations.
      const retired = await client.query<{objectId:string}>(`UPDATE assets a SET status='deleted',deleted_at=now(),updated_at=now()
        WHERE a.workspace_id=$1 AND a.id::text=$2 AND a.metadata->>'kind'='video-cover-cache' AND a.deleted_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM video_materials v WHERE v.asset_id=a.id OR v.metadata->>'coverAssetId'=a.id::text)
          AND NOT EXISTS(SELECT 1 FROM resource_items r WHERE r.asset_id=a.id)
          AND NOT EXISTS(SELECT 1 FROM assets child WHERE child.source_asset_id=a.id)
          AND NOT EXISTS(SELECT 1 FROM generation_tasks t WHERE t.input_asset_id=a.id OR t.output_asset_id=a.id
            OR position(a.id::text in COALESCE(t.input_snapshot::text,''))>0 OR position(a.id::text in t.parameters::text)>0)
          AND NOT EXISTS(SELECT 1 FROM generation_versions g WHERE a.id=ANY(g.input_asset_ids) OR a.id=ANY(g.output_asset_ids))
          AND NOT EXISTS(SELECT 1 FROM fission_original_shots s WHERE s.asset_id=a.id)
        RETURNING a.storage_object_id AS "objectId"`, [job.workspaceId,row.coverId]);
      const objects = await client.query<{id:string}>(`UPDATE storage_objects o SET retired_at=now()
        WHERE o.id=ANY($1::uuid[]) AND NOT EXISTS(SELECT 1 FROM assets a WHERE a.storage_object_id=o.id AND a.deleted_at IS NULL)
        RETURNING o.id`, [retired.rows.map(asset=>asset.objectId).filter(Boolean)]);
      await client.query(`INSERT INTO resource_storage_cleanup(storage_object_id)
        SELECT unnest($1::uuid[]) ON CONFLICT DO NOTHING`, [objects.rows.map(object=>object.id)]);
    }
    return true;
  });
}

export async function registerBuyinArchiveRoutes(app: FastifyInstance) {
  app.get('/api/v1/buyin-video-archive', async (request, reply) => {
    const user = await platformWorkspaceUser(request);
    reply.header('Cache-Control', 'private, no-store');
    const counts = await query<{status: string; count: number}>(`SELECT j.status,count(*)::int AS count
      FROM video_download_jobs j JOIN video_download_batches b ON b.id=j.batch_id
      WHERE b.workspace_id=$1 AND b.selection->>'purpose'=$2 GROUP BY j.status`, [user.workspaceId, ARCHIVE_PURPOSE]);
    const failed = await query<{sourceId: string; title: string; attempts: number; error: string}>(`SELECT j.source_id AS "sourceId",
      j.source_metadata->>'title' AS title,j.attempts,j.error_message AS error
      FROM video_download_jobs j JOIN video_download_batches b ON b.id=j.batch_id
      WHERE b.workspace_id=$1 AND b.selection->>'purpose'=$2 AND j.status='failed' ORDER BY j.updated_at DESC LIMIT 10`,
    [user.workspaceId, ARCHIVE_PURPOSE]);
    return ok(request, {enabled: process.env.ENABLE_VIDEO_DOWNLOADS !== 'false', worker: {...archiveWorkerState}, counts: Object.fromEntries((counts?.rows ?? []).map(row => [row.status, row.count])), failed: failed?.rows ?? []});
  });
  app.post('/api/v1/buyin-video-archive/backfill', async request => {
    const user = await platformWorkspaceUser(request);
    return ok(request, {queued: await withTransaction(client => enqueueBuyinVideoArchive(client, user.workspaceId, user.id))});
  });
  app.post('/api/v1/buyin-video-archive/retry', async request => {
    const user = await platformWorkspaceUser(request);
    const queued = await withTransaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`buyin-video-archive:${user.workspaceId}`]);
      const result = await client.query<{sourceId: string}>(`UPDATE video_download_jobs j SET status='awaiting_rpa',attempts=0,
        lease_token=NULL,lease_until=NULL,error_message=NULL,updated_at=now()
        FROM video_download_batches b WHERE b.id=j.batch_id AND b.workspace_id=$1
          AND b.selection->>'purpose'=$2 AND j.status='failed' RETURNING j.source_id AS "sourceId"`, [user.workspaceId, ARCHIVE_PURPOSE]);
      if (result.rowCount) await client.query(`UPDATE video_materials SET metadata=metadata || '{"downloadStatus":"queued"}'::jsonb,updated_at=now()
        WHERE workspace_id=$1 AND id::text=ANY($2::text[]) AND asset_id IS NULL`, [user.workspaceId, result.rows.map(row => row.sourceId)]);
      return result.rowCount ?? 0;
    });
    return ok(request, {queued});
  });
}
