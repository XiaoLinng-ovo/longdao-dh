CREATE TABLE output_local_audio_repairs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  variant_index integer NOT NULL CHECK (variant_index > 0),
  binding text NOT NULL,
  source_sha256 text NOT NULL,
  owner_token uuid NOT NULL,
  deadline_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed')),
  source_asset_id uuid REFERENCES assets(id),
  repaired_asset_id uuid REFERENCES assets(id),
  receipt jsonb,
  error_code text,
  source_repair_id uuid REFERENCES output_local_audio_repairs(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id,variant_index)
);
