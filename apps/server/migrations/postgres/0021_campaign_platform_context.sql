SET search_path TO commerce, public;

-- Campaign platform sync context: which platform adapter drives the sync.
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS platform_code text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS source_platform_id uuid;

CREATE INDEX IF NOT EXISTS campaigns_platform_code_idx ON campaigns (workspace_id, platform_code);

ALTER TABLE campaigns DROP CONSTRAINT IF EXISTS campaigns_source_platform_fk;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_source_platform_fk
  FOREIGN KEY (source_platform_id) REFERENCES source_platforms(id);
