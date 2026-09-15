SET search_path TO commerce, public;

-- Roles are the formal policy entity. The membership table already carries a
-- coarse role for compatibility, but role_bindings become the source for API
-- authorisation and audit decisions.

CREATE TABLE IF NOT EXISTS roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  scope text NOT NULL DEFAULT 'workspace' CHECK (scope IN ('platform','workspace','brand','resource')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','archived')),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS role_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  membership_id uuid NOT NULL REFERENCES memberships(id),
  role_id uuid NOT NULL REFERENCES roles(id),
  resource text,
  resource_id uuid,
  actions text[] NOT NULL DEFAULT '{}',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, membership_id, role_id, resource, resource_id)
);

CREATE INDEX IF NOT EXISTS role_bindings_workspace_idx ON role_bindings (workspace_id);
CREATE INDEX IF NOT EXISTS role_bindings_membership_idx ON role_bindings (membership_id);

CREATE TABLE IF NOT EXISTS brand_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id uuid NOT NULL REFERENCES brands(id),
  granting_workspace_id uuid NOT NULL REFERENCES workspaces(id),
  grantee_workspace_id uuid NOT NULL REFERENCES workspaces(id),
  actions text[] NOT NULL DEFAULT '{}',
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  revoked_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (granting_workspace_id <> grantee_workspace_id)
);

CREATE INDEX IF NOT EXISTS brand_access_grants_brand_idx ON brand_access_grants (brand_id);
CREATE INDEX IF NOT EXISTS brand_access_grants_grantee_idx ON brand_access_grants (grantee_workspace_id);

-- The existing audit_logs table has a different but compatible shape.
-- Keep the existing table as the source of truth; add indexes only if useful.
CREATE INDEX IF NOT EXISTS audit_logs_workspace_created_idx ON audit_logs (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_logs (actor_user_id, created_at DESC);
