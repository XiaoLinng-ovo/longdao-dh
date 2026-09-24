SET search_path TO commerce, public;

CREATE TABLE IF NOT EXISTS workspace_secrets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  secret_key text NOT NULL,
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  masked_value text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, secret_key)
);

CREATE INDEX IF NOT EXISTS workspace_secrets_workspace_idx
  ON workspace_secrets (workspace_id, updated_at DESC);
