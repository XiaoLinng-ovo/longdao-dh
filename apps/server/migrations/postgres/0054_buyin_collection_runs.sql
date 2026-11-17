SET search_path TO commerce, public;

CREATE TABLE buyin_collection_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  trigger_source text NOT NULL CHECK (trigger_source IN ('manual','schedule')),
  status text NOT NULL CHECK (status IN ('queued','running','importing','succeeded','partial','failed')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_directory text,
  exit_code integer,
  import_summary jsonb,
  error_message text,
  log_excerpt text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX buyin_collection_one_active_per_workspace
  ON buyin_collection_runs(workspace_id)
  WHERE status IN ('queued','running','importing');
CREATE INDEX buyin_collection_runs_workspace_created
  ON buyin_collection_runs(workspace_id, created_at DESC);

CREATE TABLE buyin_collection_schedules (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  daily_hour smallint NOT NULL DEFAULT 7 CHECK (daily_hour BETWEEN 0 AND 23),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  next_run_at timestamptz,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX buyin_collection_schedules_due
  ON buyin_collection_schedules(next_run_at)
  WHERE enabled;
