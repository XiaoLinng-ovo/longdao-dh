SET search_path TO commerce, public;

CREATE INDEX resource_sources_retention_idx ON resource_item_sources(workspace_id,user_id,resource_id,created_at);
ALTER TABLE resource_items ADD COLUMN retention_checked_at timestamptz;
CREATE INDEX resource_items_retention_scan_idx ON resource_items(retention_checked_at NULLS FIRST,id);
ALTER TABLE storage_objects ADD COLUMN retired_at timestamptz;
CREATE TABLE resource_storage_cleanup (
  storage_object_id uuid PRIMARY KEY REFERENCES storage_objects(id),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX resource_storage_cleanup_due_idx ON resource_storage_cleanup(next_attempt_at) WHERE deleted_at IS NULL;

-- Serialize new aliases with retirement so a deletion cannot race a shared-file save.
CREATE OR REPLACE FUNCTION bind_asset_storage_object() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE object_id uuid; retired timestamptz;
BEGIN
  IF TG_OP='UPDATE' AND
    (NEW.storage_provider,NEW.bucket,NEW.object_key) IS DISTINCT FROM (OLD.storage_provider,OLD.bucket,OLD.object_key)
    AND EXISTS (SELECT 1 FROM assets WHERE storage_object_id=OLD.storage_object_id AND id<>OLD.id) THEN
    RAISE EXCEPTION 'Shared storage objects are immutable';
  END IF;
  INSERT INTO storage_objects(storage_provider,bucket,object_key)
  VALUES(NEW.storage_provider,NEW.bucket,NEW.object_key)
  ON CONFLICT(storage_provider,bucket,object_key) DO NOTHING;
  SELECT id,retired_at INTO object_id,retired FROM storage_objects
  WHERE (storage_provider,bucket,object_key)=(NEW.storage_provider,NEW.bucket,NEW.object_key) FOR UPDATE;
  IF retired IS NOT NULL AND NEW.deleted_at IS NULL THEN
    RAISE EXCEPTION 'Resource storage object has expired';
  END IF;
  NEW.storage_object_id := object_id;
  RETURN NEW;
END $$;
DROP TRIGGER assets_bind_storage_object ON assets;
CREATE TRIGGER assets_bind_storage_object BEFORE INSERT OR UPDATE OF storage_provider,bucket,object_key,storage_object_id,deleted_at
ON assets FOR EACH ROW EXECUTE FUNCTION bind_asset_storage_object();
