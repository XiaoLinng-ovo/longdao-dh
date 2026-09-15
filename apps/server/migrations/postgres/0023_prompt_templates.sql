SET search_path TO commerce, public;

-- Prompt templates and immutable version history for AI generation tasks.
-- Mirrors the P2 requirement: prompt versioning, model context and manual review traceability.
CREATE TABLE IF NOT EXISTS prompt_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('frame-analysis','storyboard','product-video','batch-fission','review')),
  description text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (workspace_id, name)
);

CREATE TABLE IF NOT EXISTS prompt_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  template_id uuid NOT NULL REFERENCES prompt_templates(id),
  version integer NOT NULL,
  system_prompt text NOT NULL DEFAULT '',
  user_prompt text NOT NULL DEFAULT '',
  variables jsonb NOT NULL DEFAULT '[]'::jsonb,
  changelog text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (template_id, version)
);

CREATE INDEX IF NOT EXISTS prompt_templates_workspace_idx
  ON prompt_templates (workspace_id, updated_at DESC) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS prompt_versions_template_idx
  ON prompt_versions (template_id, version DESC) WHERE deleted_at IS NULL;
