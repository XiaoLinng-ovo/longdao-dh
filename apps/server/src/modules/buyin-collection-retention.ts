import { realpath, rm } from 'node:fs/promises';
import { join, normalize, resolve } from 'node:path';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { collectorRunsRoot } from './buyin-collection.js';
import { removeStalePeriod } from './product-selection/csv-importer.js';

export const BUYIN_RETENTION_MS = 15 * 24 * 60 * 60_000;

async function removeRunDirectory(root: string, run: {id: string; workspace_id: string; output_directory: string | null}) {
  if (!run.output_directory) return;
  const directory = join(root, run.workspace_id, run.id);
  if (resolve(run.output_directory) !== directory) throw new Error('BUYIN_RETENTION_OUTPUT_OUTSIDE_ROOT');
  const [resolvedRoot, resolvedDirectory] = await Promise.all([realpath(root), realpath(directory)]).catch(error => {
    if (error.code === 'ENOENT') return [null, null];
    throw error;
  });
  if (!resolvedRoot || !resolvedDirectory) return;
  if (join(resolvedRoot, run.workspace_id, run.id) !== normalize(resolvedDirectory)) throw new Error('BUYIN_RETENTION_OUTPUT_LINK');
  await rm(resolvedDirectory, { recursive: true, force: true });
}

export async function cleanupExpiredBuyinCollections(now = new Date()) {
  const cutoff = new Date(now.getTime() - BUYIN_RETENTION_MS);
  const workspaces = await query<{ workspace_id: string }>(`SELECT workspace_id FROM products
    WHERE metadata->>'collectionFormat'='buyin-csv-v1' AND metadata ? 'importedAt'
    UNION SELECT workspace_id FROM video_materials
    WHERE metadata->>'collectionFormat'='buyin-csv-v1' AND metadata ? 'importedAt'
    UNION SELECT workspace_id FROM buyin_collection_runs`);
  const result = { products: 0, videos: 0, snapshots: 0, runs: 0, errors: 0 };
  const failedWorkspaces = new Set<string>();
  for (const { workspace_id: workspaceId } of workspaces?.rows ?? []) {
    try {
      const removed = await withTransaction(async (client) => {
        // Match the collector's lock order; archive/reimport must not race expiry.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`buyin-video-archive:${workspaceId}`]);
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`creator-import:${workspaceId}`]);
        let products = 0, videos = 0;
        for (const period of ['近7天', '近30天'] as const) {
          const removed = await removeStalePeriod(client, workspaceId, period, [], [], [], cutoff);
          products += removed.products;
          videos += removed.videos;
        }
        await client.query(`DELETE FROM product_metrics m USING products p WHERE m.product_id=p.id AND p.workspace_id=$1
          AND p.metadata->>'collectionFormat'='buyin-csv-v1' AND m.period_end < ($2::timestamptz AT TIME ZONE 'UTC')::date`, [workspaceId, cutoff]);
        const snapshots = (await client.query(`DELETE FROM buyin_collection_snapshots s USING buyin_collection_runs r
          WHERE r.id=s.run_id AND r.workspace_id=$1 AND COALESCE(r.started_at,r.created_at) <= $2`, [workspaceId, cutoff])).rowCount ?? 0;
        return { products, videos, snapshots };
      });
      result.products += removed.products;
      result.videos += removed.videos;
      result.snapshots += removed.snapshots;
    } catch (error) {
      result.errors++;
      failedWorkspaces.add(workspaceId);
      console.warn('[buyin-retention] catalogue cleanup failed', workspaceId, error);
    }
  }
  const expiry = `status IN ('succeeded','partial','failed','cancelled','paused') AND COALESCE(started_at,created_at) <= $1`;
  const runs = await query<{ id: string; workspace_id: string }>(`SELECT id,workspace_id FROM buyin_collection_runs WHERE ${expiry}`, [cutoff]);
  const root = collectorRunsRoot();
  for (const { id, workspace_id } of runs?.rows ?? []) {
    if (failedWorkspaces.has(workspace_id)) continue;
    try {
      result.runs += await withTransaction(async client => {
        const run = await client.query<{ id: string; workspace_id: string; output_directory: string | null }>(
          `SELECT id,workspace_id,output_directory FROM buyin_collection_runs WHERE ${expiry} AND id=$2 FOR UPDATE SKIP LOCKED`, [cutoff, id]);
        if (!run.rows[0]) return 0;
        await removeRunDirectory(root, run.rows[0]);
        return (await client.query('DELETE FROM buyin_collection_runs WHERE id=$1', [id])).rowCount ?? 0;
      });
    } catch (error) {
      result.errors++;
      console.warn('[buyin-retention] run cleanup failed', id, error);
    }
  }
  return result;
}
