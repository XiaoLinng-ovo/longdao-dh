SET search_path TO commerce, public;

CREATE TABLE buyin_collection_snapshots (
  run_id uuid NOT NULL REFERENCES buyin_collection_runs(id) ON DELETE CASCADE,
  source_product_id text NOT NULL,
  data_period text NOT NULL CHECK (data_period IN ('近7天','近30天')),
  product jsonb NOT NULL,
  videos jsonb NOT NULL,
  collected_at timestamptz NOT NULL,
  PRIMARY KEY (run_id, source_product_id, data_period)
);
CREATE INDEX buyin_collection_snapshots_collected_at ON buyin_collection_snapshots (collected_at);

-- Recover the task time for extant product snapshots; data overwritten before this migration cannot be recovered.
UPDATE products p
SET metadata = p.metadata || jsonb_build_object('collectionBatchAt', COALESCE(r.started_at,r.created_at))
FROM buyin_collection_runs r
WHERE p.workspace_id=r.workspace_id AND p.metadata->>'collectionFormat'='buyin-csv-v1'
  AND p.metadata->>'collectionRunId'=r.id::text;

WITH fixed AS (
  SELECT p.id, jsonb_object_agg(period.key, CASE WHEN r.id IS NULL THEN period.value ELSE
    jsonb_set(period.value, '{metadata,collectionBatchAt}', to_jsonb(COALESCE(r.started_at,r.created_at)), true) END) AS periods
  FROM products p CROSS JOIN LATERAL jsonb_each(p.metadata->'csvPeriods') period
  LEFT JOIN buyin_collection_runs r ON r.workspace_id=p.workspace_id
    AND r.id::text=period.value#>>'{metadata,collectionRunId}'
  WHERE p.metadata->>'collectionFormat'='buyin-csv-v1'
  GROUP BY p.id
)
UPDATE products p SET metadata=jsonb_set(p.metadata,'{csvPeriods}',fixed.periods) FROM fixed WHERE fixed.id=p.id;

-- Backfill only observations still present in the database. Older overwritten payloads are not fabricated.
INSERT INTO buyin_collection_snapshots(run_id,source_product_id,data_period,product,videos,collected_at)
SELECT r.id,p.metadata->>'productId',period.key,period.value,'[]'::jsonb,
  COALESCE((period.value#>>'{metadata,importedAt}')::timestamptz,r.started_at,r.created_at)
FROM products p CROSS JOIN LATERAL jsonb_each(p.metadata->'csvPeriods') period
JOIN buyin_collection_runs r ON r.workspace_id=p.workspace_id AND r.id::text=period.value#>>'{metadata,collectionRunId}'
WHERE p.metadata->>'collectionFormat'='buyin-csv-v1' AND p.status='active'
  AND p.metadata->>'productId' IS NOT NULL AND period.key IN ('近7天','近30天')
ON CONFLICT DO NOTHING;

UPDATE video_materials v SET metadata=v.metadata || jsonb_build_object('collectionBatchAt',COALESCE(r.started_at,r.created_at))
FROM buyin_collection_runs r WHERE v.workspace_id=r.workspace_id AND v.metadata->>'collectionFormat'='buyin-csv-v1'
  AND v.metadata->>'collectionRunId'=r.id::text;

-- Old video period snapshots omitted the run ID. Recover it only for the period matching the top-level observation.
UPDATE video_materials v SET metadata=jsonb_set(v.metadata, ARRAY['csvPeriods',v.metadata->>'dataPeriod','metadata'],
  (v.metadata->'csvPeriods'->(v.metadata->>'dataPeriod')->'metadata') ||
  jsonb_build_object('collectionRunId',v.metadata->'collectionRunId','collectionBatchAt',v.metadata->'collectionBatchAt'))
WHERE v.metadata->>'collectionFormat'='buyin-csv-v1' AND v.metadata ? 'collectionRunId'
  AND v.metadata ? 'collectionBatchAt' AND (v.metadata->'csvPeriods'->(v.metadata->>'dataPeriod')->'metadata'->>'importedAt')=v.metadata->>'importedAt';
