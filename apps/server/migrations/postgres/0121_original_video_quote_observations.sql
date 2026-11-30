SET search_path TO commerce, public;

-- No historical backfill. Survive rejected-shot cleanup; expire with the owning task.
CREATE TABLE original_video_quote_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  origin_observation_id uuid NOT NULL,
  source_config_id uuid,
  source_revision integer,
  request_snapshot_sha256 text NOT NULL CHECK(request_snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object' AND evidence->>'kind'='observed-quote-only'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(task_id,attempt_id,origin_observation_id)
);
CREATE INDEX original_video_quote_observations_scope ON original_video_quote_observations(workspace_id,task_id,attempt_id);
