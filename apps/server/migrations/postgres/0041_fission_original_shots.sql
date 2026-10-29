SET search_path TO commerce, public;
CREATE TABLE fission_original_shots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id) ON DELETE CASCADE,
  variant_index integer NOT NULL,
  shot_index integer NOT NULL,
  plan_hash text NOT NULL,
  provider_job_id text,
  asset_id uuid REFERENCES assets(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(task_id,variant_index,shot_index)
);
