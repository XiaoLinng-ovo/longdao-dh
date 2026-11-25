import type { PoolClient } from 'pg';
import { withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { pauseStalledDownloads } from './video-download-lifecycle.js';

export async function lockDownloadActivation(client: PoolClient, workspaceId: string, userId: string, batchId?: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['video-download:' + workspaceId + ':' + userId]);
  await pauseStalledDownloads(client, workspaceId, userId);
  if (batchId) {
    const target = await client.query(
      "SELECT COALESCE(selection->>'purpose','selection') AS purpose FROM video_download_batches WHERE workspace_id=$1 AND created_by=$2 AND id=$3 FOR UPDATE",
      [workspaceId, userId, batchId],
    );
    if (!target.rows[0]) throw new HttpError(404, 'DOWNLOAD_BATCH_NOT_FOUND');
    if (!['selection', 'bulk'].includes(target.rows[0].purpose)) return;
  }
  const active = await client.query(
    `SELECT b.id FROM video_download_batches b
     WHERE b.workspace_id=$1 AND b.created_by=$2 AND ($3::uuid IS NULL OR b.id<>$3)
       AND COALESCE(b.selection->>'purpose','selection') IN ('selection','bulk')
       AND b.selection->>'pausedAt' IS NULL
       AND EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.batch_id=b.id
         AND j.status IN ('queued','awaiting_rpa','downloading','uploading','verifying'))
     LIMIT 1`,
    [workspaceId, userId, batchId ?? null],
  );
  if (active.rowCount) throw new HttpError(409, 'DOWNLOAD_BATCH_ACTIVE', '已有原视频批次正在执行，请先查看下载进度，完成或取消后再操作');
}

export function withDownloadActivation<T>(workspaceId: string, userId: string, batchId: string, operation: (client: PoolClient) => Promise<T>) {
  return withTransaction(async client => {
    await lockDownloadActivation(client, workspaceId, userId, batchId);
    const batch = await client.query("SELECT selection->>'pausedAt' AS paused FROM video_download_batches WHERE id=$1", [batchId]);
    if (batch.rows[0]?.paused) throw new HttpError(409, 'DOWNLOAD_BATCH_PAUSED', '本批任务已暂停，请先继续本批任务，重新核对已有文件');
    return operation(client);
  });
}
