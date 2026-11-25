SET search_path TO commerce, public;
CREATE TABLE enterprise_ai_configs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id),
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80), model text NOT NULL DEFAULT '' CHECK(length(model)<=200),
 secret jsonb, key_suffix text NOT NULL DEFAULT '', enabled boolean NOT NULL DEFAULT true,
 revision integer NOT NULL DEFAULT 1, runtime_revision integer NOT NULL DEFAULT 1,
 last_detected_at timestamptz, last_detection jsonb, validations jsonb NOT NULL DEFAULT '{}',
 legacy_source_id uuid, deleted_at timestamptz, updated_by uuid REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(organization_id,id)
);
CREATE UNIQUE INDEX enterprise_ai_config_names ON enterprise_ai_configs(organization_id,lower(name)) WHERE deleted_at IS NULL;
CREATE TABLE enterprise_ai_config_versions (
 config_id uuid NOT NULL REFERENCES enterprise_ai_configs(id), revision integer NOT NULL,
 model text NOT NULL, secret jsonb, legacy_source_id uuid, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(config_id,revision)
);
CREATE TABLE enterprise_ai_bindings (
 organization_id uuid NOT NULL REFERENCES organizations(id), capability text NOT NULL,
 config_id uuid, revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid REFERENCES users(id),
 PRIMARY KEY(organization_id,capability), FOREIGN KEY(organization_id,config_id) REFERENCES enterprise_ai_configs(organization_id,id),
 CHECK(capability IN ('storyboard','video_analysis','video_generation','transcript_proofread','reference_image_chat','reference_image_edit'))
);
INSERT INTO enterprise_ai_configs(organization_id,name,model,secret,key_suffix,enabled,updated_by,legacy_source_id)
 SELECT s.organization_id,'原企业配置 '||row_number() OVER(PARTITION BY s.organization_id ORDER BY m.model),m.model,s.secret,s.key_suffix,true,s.updated_by,s.organization_id
 FROM enterprise_ai_settings s CROSS JOIN LATERAL (SELECT DISTINCT value AS model FROM jsonb_each_text(s.bindings) WHERE value<>'') m;
INSERT INTO enterprise_ai_configs(organization_id,name,secret,key_suffix,enabled,updated_by,legacy_source_id)
 SELECT s.organization_id,'原企业配置',s.secret,s.key_suffix,true,s.updated_by,s.organization_id FROM enterprise_ai_settings s
 WHERE s.secret IS NOT NULL AND NOT EXISTS(SELECT 1 FROM enterprise_ai_configs c WHERE c.organization_id=s.organization_id);
INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret,legacy_source_id)
 SELECT id,runtime_revision,model,secret,legacy_source_id FROM enterprise_ai_configs;
INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id)
 SELECT s.organization_id,b.key,c.id FROM enterprise_ai_settings s CROSS JOIN LATERAL jsonb_each_text(s.bindings) b
 JOIN enterprise_ai_configs c ON c.organization_id=s.organization_id AND c.model=b.value WHERE b.value<>'';
ALTER TABLE fission_original_shots ADD COLUMN enterprise_config_id uuid REFERENCES enterprise_ai_configs(id), ADD COLUMN enterprise_config_revision integer;
