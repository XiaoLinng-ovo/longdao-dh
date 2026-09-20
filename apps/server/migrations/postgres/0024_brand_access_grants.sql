SET search_path TO commerce, public;

-- `brand_access_grants` was introduced in 0010 with the early columns needed by
-- the RBAC/audit module. This migration aligns it with the platform reference
-- design: the grantor Workspace owns the Brand by default, the grantee Workspace
-- receives an explicit scoped access grant, and every query still requires a
-- Workspace/Brand boundary. `resource_scope` stores the optional resource range
-- (for example, `video_material:UUID`) while `brand_id` remains the mandatory
-- resource root.

ALTER TABLE brand_access_grants
  ADD COLUMN IF NOT EXISTS grantor_workspace_id uuid REFERENCES workspaces(id);

ALTER TABLE brand_access_grants
  ADD COLUMN IF NOT EXISTS resource_scope text NOT NULL DEFAULT '';

UPDATE brand_access_grants
   SET grantor_workspace_id = granting_workspace_id
 WHERE grantor_workspace_id IS NULL
   AND granting_workspace_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'commerce'
       AND table_name = 'brand_access_grants'
       AND column_name = 'grantor_workspace_id'
       AND is_nullable = 'YES'
  ) THEN
    ALTER TABLE brand_access_grants ALTER COLUMN grantor_workspace_id SET NOT NULL;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'commerce'
       AND t.relname = 'brand_access_grants'
       AND c.conname = 'brand_access_grants_grantor_check'
  ) THEN
    ALTER TABLE brand_access_grants
      ADD CONSTRAINT brand_access_grants_grantor_check
      CHECK (grantor_workspace_id <> grantee_workspace_id);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS brand_access_grants_grantor_idx
  ON brand_access_grants (grantor_workspace_id, brand_id, created_at DESC);

CREATE INDEX IF NOT EXISTS brand_access_grants_grantee_brand_idx
  ON brand_access_grants (grantee_workspace_id, brand_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS brand_access_grants_scope_start_unique_idx
  ON brand_access_grants (grantor_workspace_id, grantee_workspace_id, brand_id, resource_scope, starts_at);


