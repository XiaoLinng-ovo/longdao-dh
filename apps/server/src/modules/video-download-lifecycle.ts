import type { PoolClient } from 'pg';
import { withTransaction } from '../infrastructure/postgres.js';

// Batch locks are shared with claims and activation so a paused batch cannot be leased.
export async function pauseStalledDownloads(client: PoolClient, workspaceId?: string, userId?: string) {
  const stalled = `EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.batch_id=b.id
      AND j.status IN ('queued','awaiting_rpa','downloading','uploading','verifying'))
    AND NOT EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.batch_id=b.id
      AND (j.updated_at>now()-interval '30 minutes'
        OR (j.status IN ('downloading','uploading','verifying') AND j.lease_until>now())))`;
  const candidates = await client.query<{id:string}>(`SELECT b.id FROM video_download_batches b
    WHERE ($1::uuid IS NULL OR b.workspace_id=$1) AND ($2::uuid IS NULL OR b.created_by=$2)
      AND COALESCE(b.selection->>'purpose','selection') IN ('selection','bulk')
      AND b.selection->>'pausedAt' IS NULL AND ${stalled}
    ORDER BY b.id FOR UPDATE OF b SKIP LOCKED`, [workspaceId??null,userId??null]);
  if (!candidates.rowCount) return;
  await client.query(`UPDATE video_download_batches b SET selection=selection ||
    jsonb_build_object('pausedAt',now(),'pauseReason','stalled')
    WHERE b.id=ANY($1::uuid[]) AND ${stalled}`, [candidates.rows.map(row=>row.id)]);
}

export function refreshDownloadLifecycle(workspaceId: string, userId: string) {
  return withTransaction(client=>pauseStalledDownloads(client,workspaceId,userId));
}
