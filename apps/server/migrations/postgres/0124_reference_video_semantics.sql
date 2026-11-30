SET search_path TO commerce, public;
CREATE TABLE reference_video_semantic_settings (
 workspace_id uuid PRIMARY KEY REFERENCES workspaces(id), organization_id uuid NOT NULL REFERENCES organizations(id),
 source_config_id uuid NOT NULL, source_revision integer NOT NULL CHECK(source_revision>0),
 binding_revision integer NOT NULL CHECK(binding_revision>0), enterprise_revision integer NOT NULL CHECK(enterprise_revision>0),
 enabled boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 compatibility_sha256 text NOT NULL CHECK(compatibility_sha256 ~ '^[a-f0-9]{64}$'),
 outbound_authorization_sha256 text NOT NULL CHECK(outbound_authorization_sha256 ~ '^[a-f0-9]{64}$'),
 valid_until timestamptz NOT NULL, updated_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(organization_id,source_config_id) REFERENCES enterprise_ai_configs(organization_id,id)
);
CREATE FUNCTION validate_reference_video_semantic_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM workspaces WHERE id=NEW.workspace_id AND organization_id=NEW.organization_id) THEN
  RAISE EXCEPTION 'REFERENCE_VIDEO_ENTERPRISE_SCOPE_INVALID';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.workspace_id<>OLD.workspace_id OR NEW.organization_id<>OLD.organization_id
   OR NEW.created_at<>OLD.created_at OR NEW.revision<>OLD.revision+1) THEN
  RAISE EXCEPTION 'REFERENCE_VIDEO_SETTING_REVISION_INVALID';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reference_video_semantic_scope BEFORE INSERT OR UPDATE ON reference_video_semantic_settings
 FOR EACH ROW EXECUTE FUNCTION validate_reference_video_semantic_scope();
