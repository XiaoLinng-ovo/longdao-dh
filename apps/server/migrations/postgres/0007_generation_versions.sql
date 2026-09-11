SET search_path TO commerce, public;

CREATE TABLE IF NOT EXISTS generation_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  version integer NOT NULL CHECK (version >= 1),
  provider text,
  model text,
  prompt_version text,
  input_asset_ids uuid[] NOT NULL DEFAULT '{}',
  output_asset_ids uuid[] NOT NULL DEFAULT '{}',
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  cost numeric(18,6) CHECK (cost IS NULL OR cost >= 0),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, version)
);

CREATE INDEX IF NOT EXISTS generation_versions_task_idx ON generation_versions (task_id, version DESC);
