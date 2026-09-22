SET search_path TO commerce, public;

CREATE TABLE IF NOT EXISTS workspace_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  section text NOT NULL CHECK (section IN ('general','data-sources','business-rules','security')),
  values jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, section)
);

CREATE INDEX IF NOT EXISTS workspace_settings_workspace_idx
  ON workspace_settings (workspace_id, updated_at DESC);
