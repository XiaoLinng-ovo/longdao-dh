SET search_path TO commerce, public;

ALTER TABLE buyin_collection_runs
  DROP CONSTRAINT IF EXISTS buyin_collection_runs_status_check;

ALTER TABLE buyin_collection_runs
  ADD CONSTRAINT buyin_collection_runs_status_check
  CHECK (status IN ('queued','running','importing','paused','succeeded','partial','failed'));

DROP INDEX IF EXISTS buyin_collection_one_active_per_workspace;

CREATE UNIQUE INDEX buyin_collection_one_active_per_workspace
  ON buyin_collection_runs(workspace_id)
  WHERE status IN ('queued','running','importing','paused');
