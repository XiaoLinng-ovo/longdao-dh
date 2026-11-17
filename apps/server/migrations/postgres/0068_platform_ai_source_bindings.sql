ALTER TABLE ai_model_configs ADD COLUMN config_revision integer NOT NULL DEFAULT 1;

CREATE FUNCTION bump_ai_model_config_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(OLD.base_url, OLD.api_key, OLD.model, OLD.enabled, OLD.deleted_at)
     IS DISTINCT FROM ROW(NEW.base_url, NEW.api_key, NEW.model, NEW.enabled, NEW.deleted_at) THEN
    NEW.config_revision := OLD.config_revision + 1;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER ai_model_config_revision BEFORE UPDATE ON ai_model_configs
  FOR EACH ROW EXECUTE FUNCTION bump_ai_model_config_revision();

ALTER TABLE platform_ai_capabilities ADD COLUMN source_config_id uuid REFERENCES ai_model_configs(id);
CREATE INDEX platform_ai_capabilities_source_idx ON platform_ai_capabilities(source_config_id);

-- Only link an unambiguous match within the last editor's administrator scope.
WITH matches AS (
  SELECT p.capability, array_agg(c.id) AS ids
  FROM platform_ai_capabilities p JOIN ai_model_configs c
    ON rtrim(btrim(c.base_url), '/') = rtrim(btrim(p.base_url), '/')
    AND btrim(c.model) = btrim(p.model) AND btrim(c.api_key) = btrim(p.api_key)
  WHERE c.enabled AND c.deleted_at IS NULL AND btrim(p.model) <> '' AND btrim(p.api_key) <> ''
    AND btrim(p.base_url) ~* '^https?://[^/?#]+[^?#]*$'
    AND EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id=c.workspace_id
      AND m.user_id=p.updated_by AND m.role='platform_admin')
  GROUP BY p.capability HAVING count(*) = 1
)
UPDATE platform_ai_capabilities p SET source_config_id=m.ids[1], base_url='', model='', api_key=NULL
FROM matches m WHERE m.capability=p.capability;

ALTER TABLE platform_ai_capabilities ADD CONSTRAINT platform_ai_bound_without_copies
  CHECK (source_config_id IS NULL OR (base_url='' AND model='' AND api_key IS NULL));

ALTER TABLE fission_original_shots ADD COLUMN provider_config_fingerprint text;
