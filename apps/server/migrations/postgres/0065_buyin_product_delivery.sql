SET search_path TO commerce, public;

ALTER TABLE buyin_collection_runs DROP CONSTRAINT IF EXISTS buyin_collection_runs_status_check;
ALTER TABLE buyin_collection_runs ADD CONSTRAINT buyin_collection_runs_status_check
  CHECK (status IN ('queued','running','importing','paused','succeeded','partial','failed','cancelled'));

CREATE TABLE IF NOT EXISTS buyin_collection_receipts (
  run_id uuid NOT NULL REFERENCES buyin_collection_runs(id) ON DELETE CASCADE,
  product_source_id text NOT NULL,
  payload_hash text NOT NULL,
  video_count integer NOT NULL CHECK (video_count >= 0),
  committed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, product_source_id)
);

UPDATE buyin_collection_runs SET status='paused', updated_at=now()
  WHERE status IN ('queued','running','importing');
UPDATE buyin_collection_schedules SET enabled=false, next_run_at=NULL, updated_at=now()
  WHERE config->>'deliveryMode' IS DISTINCT FROM 'per-product-v1';
