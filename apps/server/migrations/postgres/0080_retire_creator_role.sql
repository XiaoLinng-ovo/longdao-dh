SET search_path TO commerce, public;

-- Keep real accounts and their content; only the obsolete role is retired.
UPDATE memberships SET role = 'brand_operator' WHERE role = 'creator';
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check
  CHECK (role IN ('brand_operator', 'reviewer', 'agency_operator', 'platform_admin'));

-- Preserve explicit grants, including deployments with both legacy role codes.
DO $$
DECLARE
  legacy_role uuid;
  operator_role uuid;
  binding record;
  existing_binding uuid;
BEGIN
  SELECT id INTO legacy_role FROM roles WHERE code = 'creator';
  IF legacy_role IS NULL THEN RETURN; END IF;
  SELECT id INTO operator_role FROM roles WHERE code = 'brand_operator';
  IF operator_role IS NULL THEN
    UPDATE roles SET code = 'brand_operator', name = '品牌运营', updated_at = now()
      WHERE id = legacy_role;
    RETURN;
  END IF;

  FOR binding IN SELECT * FROM role_bindings WHERE role_id = legacy_role ORDER BY id LOOP
    SELECT id INTO existing_binding FROM role_bindings
      WHERE role_id = operator_role AND workspace_id = binding.workspace_id
        AND membership_id = binding.membership_id
        AND resource IS NOT DISTINCT FROM binding.resource
        AND resource_id IS NOT DISTINCT FROM binding.resource_id
      ORDER BY id LIMIT 1;
    IF existing_binding IS NULL THEN
      UPDATE role_bindings SET role_id = operator_role, updated_at = now() WHERE id = binding.id;
    ELSE
      UPDATE role_bindings SET
        actions = ARRAY(SELECT DISTINCT unnest(actions || binding.actions) ORDER BY 1),
        expires_at = CASE WHEN expires_at IS NULL OR binding.expires_at IS NULL THEN NULL
          ELSE GREATEST(expires_at, binding.expires_at) END,
        updated_at = now()
        WHERE id = existing_binding;
      DELETE FROM role_bindings WHERE id = binding.id;
    END IF;
  END LOOP;
  DELETE FROM roles WHERE id = legacy_role;
END $$;

ALTER TABLE roles ADD CONSTRAINT roles_no_creator_check
  CHECK (lower(btrim(code)) <> 'creator');
