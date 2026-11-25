import { sharedGenerationSource } from './creation-privacy.js';
import { resourceRetentionDays } from './resource-retention.js';

// Source ownership and expiry are checked before grouping, media access or reuse.
export const validResourceSources = `WITH retention_windows AS MATERIALIZED (
  SELECT resource_id,user_id,min(created_at) AS saved_at FROM resource_item_sources
  WHERE workspace_id=$1 GROUP BY resource_id,user_id
), valid_sources AS (
  SELECT s.*,rw.saved_at AS retention_saved_at FROM resource_item_sources s
  JOIN retention_windows rw ON rw.resource_id=s.resource_id AND rw.user_id=s.user_id AND rw.saved_at+interval '${resourceRetentionDays} days'>now()
  JOIN resource_items ri ON ri.workspace_id=s.workspace_id AND ri.id=s.resource_id
  LEFT JOIN video_materials sv ON s.source_type IN ('favorite','like') AND sv.id=s.source_id
  LEFT JOIN products sp ON sp.id=sv.product_id AND sp.workspace_id=sv.workspace_id
  LEFT JOIN generation_tasks st ON s.source_type='generation' AND st.id=s.source_id AND st.workspace_id=s.workspace_id
  WHERE s.workspace_id=$1 AND (s.user_id=$2 OR (${sharedGenerationSource})) AND s.revoked_at IS NULL AND CASE
    WHEN s.source_type IN ('upload','manual') THEN EXISTS(
      SELECT 1 FROM assets sa WHERE sa.id=s.source_id AND sa.id=ri.asset_id
        AND sa.workspace_id=$1 AND sa.deleted_at IS NULL)
    WHEN s.source_type IN ('favorite','like') THEN sv.id IS NOT NULL AND sv.metadata->>'archivedAt' IS NULL
      AND ((s.source_type='favorite' AND EXISTS(SELECT 1 FROM video_favorites f WHERE f.workspace_id=$1 AND f.user_id=$2 AND f.material_id=sv.id))
        OR (s.source_type='like' AND EXISTS(SELECT 1 FROM video_likes f WHERE f.workspace_id=$1 AND f.user_id=$2 AND f.material_id=sv.id)))
      AND (sv.workspace_id=$1 OR (sv.workspace_id=$3::uuid AND sp.status='active' AND sp.external_platform='doubao_search'
        AND (sp.metadata->>'importedFrom'='final_products.json' OR sp.metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1'))
        AND sv.metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1')
        AND NOT EXISTS(SELECT 1 FROM workspace_settings ws WHERE ws.workspace_id=$1 AND ws.section='data-sources'
          AND ws.values->>'selectionCollectionResetAt' IS NOT NULL)))
    WHEN s.source_type='snapshot' THEN EXISTS(SELECT 1 FROM selection_snapshots sn
      JOIN selection_snapshot_items si ON si.snapshot_id=sn.id AND si.source_slot=s.source_slot
      WHERE sn.id=s.source_id AND sn.workspace_id=$1 AND sn.created_by=$2
        AND si.archive_status='ready' AND si.image_asset_id=ri.asset_id)
    WHEN s.source_type='generation' THEN st.created_by=s.user_id AND st.task_type IN ('product-video','batch-fission')
      AND ((ri.asset_id IS NULL AND s.source_slot='task' AND ri.generation_task_id=st.id)
        OR st.output_asset_id=ri.asset_id OR EXISTS(SELECT 1 FROM generation_versions gv
        WHERE gv.task_id=st.id AND ri.asset_id=ANY(gv.output_asset_ids)))
    ELSE false END
)`;

