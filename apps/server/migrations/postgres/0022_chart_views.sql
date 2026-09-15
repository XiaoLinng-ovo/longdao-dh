SET search_path TO commerce, public;

-- Saved analytics views so operators can persist report filters and chart layouts.
CREATE TABLE IF NOT EXISTS chart_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  name text NOT NULL,
  view_type text NOT NULL CHECK (view_type IN ('line','bar','funnel','table','metric')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);

CREATE INDEX IF NOT EXISTS chart_views_workspace_updated_idx
  ON chart_views (workspace_id, updated_at DESC);
