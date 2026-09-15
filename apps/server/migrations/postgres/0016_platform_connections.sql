SET search_path TO commerce, public;

-- Platform connection metadata for longdao integrations.
CREATE TABLE IF NOT EXISTS source_platforms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  source_platform_id uuid NOT NULL REFERENCES source_platforms(id),
  platform_code text NOT NULL,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  auth_state text NOT NULL DEFAULT 'disconnected' CHECK (auth_state IN ('disconnected','authorizing','authorized','refresh_failed','revoked')),
  encrypted_credential_ref text,
  credential_expires_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform_code, display_name)
);

CREATE INDEX IF NOT EXISTS platform_connections_workspace_status_idx
  ON platform_connections (workspace_id, status);

CREATE INDEX IF NOT EXISTS platform_connections_workspace_auth_state_idx
  ON platform_connections (workspace_id, auth_state);

CREATE INDEX IF NOT EXISTS platform_connections_platform_code_idx
  ON platform_connections (workspace_id, platform_code);

CREATE INDEX IF NOT EXISTS source_platforms_code_status_idx
  ON source_platforms (code, status)
  WHERE status = 'active';

INSERT INTO source_platforms (code, name, status, capabilities)
VALUES
  ('douyin', '抖音', 'active', '{"syncProducts":true,"syncMaterials":true,"campaigns":true,"metrics":true,"oauth":true}'::jsonb),
  ('kuaishou', '快手', 'active', '{"syncProducts":true,"syncMaterials":true,"campaigns":true,"metrics":true,"oauth":true}'::jsonb),
  ('internal_manual', '内部手动', 'active', '{"syncProducts":false,"syncMaterials":false,"campaigns":true,"metrics":true,"oauth":false}'::jsonb)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    status = EXCLUDED.status,
    capabilities = EXCLUDED.capabilities,
    updated_at = now();
