SET search_path TO commerce, public;

CREATE TABLE IF NOT EXISTS workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  type text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','running','succeeded','failed','cancelled')),
  current_step_id uuid,
  product_id uuid REFERENCES products(id),
  video_id uuid REFERENCES video_materials(id),
  campaign_id uuid,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workflows_workspace_idx ON workflows (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS workflow_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  step_order integer NOT NULL CHECK (step_order >= 0),
  step_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','succeeded','failed','skipped')),
  input_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, step_order)
);

ALTER TABLE workflows
  ADD CONSTRAINT workflows_current_step_fk
  FOREIGN KEY (current_step_id) REFERENCES workflow_steps(id) DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX IF NOT EXISTS workflow_steps_workflow_idx ON workflow_steps (workflow_id, step_order);
