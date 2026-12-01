SET search_path TO commerce, public;

INSERT INTO source_platforms (code, name, status, capabilities)
VALUES (
  'buyin_selected_alliance',
  '百应精选联盟',
  'active',
  '{"oauth":true,"productSearch":true,"productDetail":false,"sku":false,"popularVideos":false}'::jsonb
)
ON CONFLICT (code) DO UPDATE
SET name=EXCLUDED.name,
    status=EXCLUDED.status,
    capabilities=EXCLUDED.capabilities,
    updated_at=now();

CREATE TABLE buyin_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
  platform_connection_id uuid REFERENCES platform_connections(id) ON DELETE SET NULL,
  subject_type text,
  subject_id text,
  display_name text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','connected','permission_missing','expired','refresh_failed','revoked')),
  capabilities jsonb NOT NULL DEFAULT '{"productSearch":false,"productDetail":false,"sku":false,"popularVideos":false}'::jsonb,
  credential_ciphertext text,
  credential_iv text,
  credential_auth_tag text,
  encryption_key_version smallint NOT NULL DEFAULT 1 CHECK (encryption_key_version > 0),
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  last_verified_at timestamptz,
  last_refresh_at timestamptz,
  last_error_code text,
  last_error_message text,
  connected_by uuid REFERENCES users(id) ON DELETE SET NULL,
  connected_at timestamptz,
  revoked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((credential_ciphertext IS NULL AND credential_iv IS NULL AND credential_auth_tag IS NULL)
      OR (credential_ciphertext IS NOT NULL AND credential_iv IS NOT NULL AND credential_auth_tag IS NOT NULL))
);

CREATE INDEX buyin_authorizations_status_expiry
  ON buyin_authorizations(status, access_token_expires_at)
  WHERE status IN ('connected','refresh_failed');

CREATE TABLE buyin_authorization_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state_hash text NOT NULL UNIQUE CHECK (length(state_hash) = 64),
  redirect_path text NOT NULL DEFAULT '/product-selection'
    CHECK (redirect_path = '/product-selection'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX buyin_authorization_transactions_expiry
  ON buyin_authorization_transactions(expires_at)
  WHERE consumed_at IS NULL;

CREATE INDEX buyin_authorization_transactions_workspace_pending
  ON buyin_authorization_transactions(workspace_id)
  WHERE invalidated_at IS NULL;

CREATE INDEX buyin_authorization_transactions_workspace_created
  ON buyin_authorization_transactions(workspace_id, created_at);

ALTER TABLE buyin_collection_runs
  ADD COLUMN source_mode text NOT NULL DEFAULT 'browser_legacy'
    CHECK (source_mode IN ('official_api','browser_legacy')),
  ADD COLUMN connection_id uuid REFERENCES platform_connections(id) ON DELETE SET NULL,
  ADD COLUMN authorization_subject_id text;

CREATE INDEX buyin_collection_runs_connection_created
  ON buyin_collection_runs(connection_id, created_at DESC)
  WHERE connection_id IS NOT NULL;
