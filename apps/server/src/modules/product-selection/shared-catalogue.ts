import { query } from '../../infrastructure/postgres.js';
import type { PoolClient } from 'pg';

/** Only this explicitly designated workspace publishes the platform catalogue. */
export function sharedCatalogueWorkspaceId(): string | undefined {
  const configured = process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
  const value = configured === undefined ? '20000000-0000-0000-0000-000000000001' : configured.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
}

/** Public catalogue access never grants access to unrelated assets or tenant writes. */
export async function sharedCatalogueEnabled(workspaceId: string, client?: PoolClient): Promise<boolean> {
  const result = await (client ? client.query.bind(client) : query)(
    `SELECT 1 FROM workspace_settings WHERE workspace_id=$1 AND section='data-sources'
      AND values->>'selectionCollectionResetAt' IS NOT NULL`, [workspaceId]);
  return !result?.rowCount;
}

export async function resolveSharedVideo(viewerWorkspaceId: string, sourceId: string, client?: PoolClient): Promise<{ id: string; workspaceId: string; productId: string } | undefined> {
  const workspaceId = sharedCatalogueWorkspaceId();
  if (!workspaceId || !await sharedCatalogueEnabled(viewerWorkspaceId, client)) return undefined;
  const result = await (client ? client.query.bind(client) : query)<{ id: string; workspaceId: string; productId: string }>(
    `SELECT v.id, v.workspace_id AS "workspaceId", v.product_id AS "productId"
      FROM video_materials v JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
      WHERE v.workspace_id=$1 AND (v.id::text=$2 OR v.metadata->>'originalSourceId'=$2)
        AND v.metadata->>'archivedAt' IS NULL AND p.status='active' AND p.external_platform='doubao_search'
        AND (p.metadata->>'importedFrom'='final_products.json' OR p.metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1'))
        AND v.metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1')
      ORDER BY (v.id::text=$2) DESC, v.created_at DESC, v.id LIMIT 1 ${client ? 'FOR SHARE OF v,p' : ''}`,
    [workspaceId, sourceId],
  );
  return result?.rows[0];
}
