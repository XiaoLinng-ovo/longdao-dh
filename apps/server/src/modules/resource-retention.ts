import { withTransaction } from '../infrastructure/postgres.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { sharedCatalogueWorkspaceId } from './product-selection/shared-catalogue.js';
import { expireRedundantOutputCandidates } from './output-candidate-retention.js';

export const resourceRetentionDays = 15;

// Include revoked sources: unliking, restoring or repairing an index must not restart the clock.
export const resourceRetentionWindows = `SELECT workspace_id,user_id,resource_id,min(created_at) AS saved_at,
  min(created_at)+interval '${resourceRetentionDays} days' AS expires_at
  FROM resource_item_sources GROUP BY workspace_id,user_id,resource_id`;

/** Expire library-owned files, retaining shared catalogue originals and live consumers. */
export async function sweepResourceRetention(limit = 100) {
  await expireRedundantOutputCandidates(limit);
  const expired = await withTransaction(async client => {
    const screenshots=await client.query<{id:string;objectId:string}>(
      "SELECT a.id,a.storage_object_id AS \"objectId\" FROM assets a WHERE a.deleted_at IS NULL AND a.metadata->>'kind'='appeal-private' AND a.created_at<now()-interval '30 days' AND NOT EXISTS(SELECT 1 FROM appeal_attachments x JOIN generation_appeals c ON c.id=x.appeal_id WHERE x.asset_id=a.id AND (c.status NOT IN ('resolved','rejected','withdrawn') OR c.updated_at>now()-interval '30 days')) ORDER BY a.id LIMIT $1 FOR UPDATE SKIP LOCKED",[limit]);
    if(screenshots.rowCount){
      await client.query("UPDATE assets SET deleted_at=now(),status='deleted',updated_at=now() WHERE id=ANY($1::uuid[])",[screenshots.rows.map(row=>row.id)]);
      const retired=await client.query<{id:string}>("UPDATE storage_objects o SET retired_at=now() WHERE o.id=ANY($1::uuid[]) AND NOT EXISTS(SELECT 1 FROM assets a WHERE a.storage_object_id=o.id AND a.deleted_at IS NULL) RETURNING o.id",[screenshots.rows.map(row=>row.objectId)]);
      await client.query('INSERT INTO resource_storage_cleanup(storage_object_id) SELECT unnest($1::uuid[]) ON CONFLICT DO NOTHING',[retired.rows.map(row=>row.id)]);
    }
    // Lock the identity rows used by archive() before checking sources and locking files.
    const candidates = await client.query<{id:string;assetId:string}>(`WITH windows AS MATERIALIZED (${resourceRetentionWindows})
      SELECT i.id,COALESCE(i.asset_id,v.asset_id) AS "assetId" FROM resource_items i
      LEFT JOIN video_materials v ON v.id=i.material_id AND v.workspace_id=i.workspace_id
      JOIN assets a ON a.id=COALESCE(i.asset_id,v.asset_id) AND a.workspace_id=i.workspace_id
      WHERE a.deleted_at IS NULL
        AND EXISTS(SELECT 1 FROM windows w WHERE w.resource_id=i.id AND w.expires_at<=now())
        AND NOT EXISTS(SELECT 1 FROM resource_items sibling LEFT JOIN video_materials sv ON sv.id=sibling.material_id
          JOIN windows w ON w.resource_id=sibling.id
          WHERE COALESCE(sibling.asset_id,sv.asset_id)=a.id AND w.expires_at>now())
        AND NOT EXISTS(SELECT 1 FROM video_materials cv LEFT JOIN products p ON p.id=cv.product_id
          WHERE cv.asset_id=a.id AND (cv.workspace_id=$1::uuid OR cv.metadata ? 'collectionFormat'
            OR p.metadata ? 'collectionFormat' OR p.metadata ? 'importedFrom'))
      ORDER BY i.retention_checked_at NULLS FIRST,i.id LIMIT $2 FOR UPDATE OF i SKIP LOCKED`, [sharedCatalogueWorkspaceId() ?? null, limit]);
    let count = 0;
    for (const candidate of candidates.rows) {
      // Rotate deferred files so a page of active consumers cannot starve the rest of the library.
      await client.query('UPDATE resource_items SET retention_checked_at=now() WHERE id=$1', [candidate.id]);
      const family = await client.query<{id:string;objectId:string}>(`WITH RECURSIVE family AS (
        SELECT id FROM assets WHERE id=$1 UNION SELECT a.id FROM assets a JOIN family f ON a.source_asset_id=f.id
      ) SELECT a.id,a.storage_object_id AS "objectId" FROM assets a JOIN family f ON f.id=a.id
        WHERE a.deleted_at IS NULL ORDER BY a.id FOR UPDATE OF a`, [candidate.assetId]);
      if (!family.rowCount) continue;
      const ids = family.rows.map(row => row.id);
      const protectedFile = await client.query(`SELECT 1 WHERE EXISTS(
        SELECT 1 FROM resource_items i LEFT JOIN video_materials v ON v.id=i.material_id AND v.workspace_id=i.workspace_id
        JOIN (${resourceRetentionWindows}) w ON w.resource_id=i.id
        WHERE COALESCE(i.asset_id,v.asset_id)=ANY($1::uuid[]) AND w.expires_at>now()) OR EXISTS(
        SELECT 1 FROM generation_tasks t WHERE t.status IN ('queued','running') AND (
          t.input_asset_id=ANY($1::uuid[]) OR t.output_asset_id=ANY($1::uuid[])
          OR EXISTS(SELECT 1 FROM unnest($1::uuid[]) a(id) WHERE
            t.input_snapshot->'imageAssetIds' ? a.id::text OR t.input_snapshot->'source'->>'assetId'=a.id::text)
          OR EXISTS(SELECT 1 FROM unnest($1::uuid[]) a(id) WHERE position(a.id::text in t.parameters::text)>0)
          OR EXISTS(SELECT 1 FROM generation_versions gv WHERE gv.task_id=t.id
            AND (gv.input_asset_ids && $1::uuid[] OR gv.output_asset_ids && $1::uuid[]))))`, [ids]);
      if (protectedFile.rowCount) continue;
      const appealHold=await client.query("SELECT 1 FROM generation_appeals c WHERE (c.status NOT IN ('resolved','rejected','withdrawn') OR c.updated_at>now()-interval '30 days') AND (EXISTS(SELECT 1 FROM appeal_attachments x WHERE x.appeal_id=c.id AND x.asset_id=ANY($1::uuid[])) OR EXISTS(SELECT 1 FROM fission_original_shots s WHERE s.task_id=c.task_id AND s.asset_id=ANY($1::uuid[])) OR EXISTS(SELECT 1 FROM generation_tasks t WHERE t.id=c.task_id AND t.output_asset_id=ANY($1::uuid[]))) LIMIT 1",[ids]);
      if(appealHold.rowCount)continue;
      await client.query(`UPDATE assets SET deleted_at=now(),status='deleted',updated_at=now(),
        metadata=metadata||jsonb_build_object('resourceCenterExpiredAt',now()) WHERE id=ANY($1::uuid[])`, [ids]);
      // Only retire bytes once every workspace alias has released them.
      const objects = await client.query<{id:string}>(`UPDATE storage_objects o SET retired_at=now()
        WHERE o.id=ANY($1::uuid[]) AND NOT EXISTS(SELECT 1 FROM assets a WHERE a.storage_object_id=o.id AND a.deleted_at IS NULL)
        RETURNING o.id`, [family.rows.map(row => row.objectId)]);
      await client.query(`INSERT INTO resource_storage_cleanup(storage_object_id)
        SELECT unnest($1::uuid[]) ON CONFLICT DO NOTHING`, [objects.rows.map(row => row.id)]);
      count += family.rowCount ?? 0;
    }
    return count;
  });
  let deleted = 0, failed = 0;
  // Claim a retry lease durably; another process can recover it after a crash.
  const pending = await withTransaction(async client => (await client.query<{id:string;bucket:string;objectKey:string}>(`
    WITH due AS (SELECT storage_object_id FROM resource_storage_cleanup
      WHERE deleted_at IS NULL AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED),
    claimed AS (UPDATE resource_storage_cleanup q SET attempts=attempts+1,next_attempt_at=now()+interval '5 minutes'
      FROM due WHERE q.storage_object_id=due.storage_object_id RETURNING q.storage_object_id)
    SELECT o.id,o.bucket,o.object_key AS "objectKey" FROM claimed c JOIN storage_objects o ON o.id=c.storage_object_id`, [limit])).rows);
  for (const object of pending) {
    const storage = getObjectStorage();
    let removed = await storage.deleteObject(object.bucket, object.objectKey).catch(() => false);
    // Historical buckets may already be gone; permission/network failures are not proof of absence.
    if (!removed) removed = await storage.checkObject(object.bucket, object.objectKey).then(exists => !exists).catch(() => false);
    if (!removed) { failed++; continue; }
    await withTransaction(client => client.query('UPDATE resource_storage_cleanup SET deleted_at=now() WHERE storage_object_id=$1', [object.id]));
    deleted++;
  }
  return {expired, deleted, failed};
}
