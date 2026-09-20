SET search_path TO commerce, public;

-- Workspace-level OpenAI-compatible model provider configuration.
-- The API key is stored as text for local development; production should
-- encrypt it or use a secrets manager. The list endpoint always masks it.
CREATE TABLE IF NOT EXISTS ai_model_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  name text NOT NULL,
  provider text NOT NULL DEFAULT 'openai-compatible' CHECK (provider = 'openai-compatible'),
  base_url text NOT NULL,
  api_key text,
  model text,
  enabled boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (workspace_id, name)
);

CREATE INDEX IF NOT EXISTS ai_model_configs_workspace_idx
  ON ai_model_configs (workspace_id, updated_at DESC) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS ai_model_configs_default_idx
  ON ai_model_configs (workspace_id, is_default) WHERE deleted_at IS NULL;
