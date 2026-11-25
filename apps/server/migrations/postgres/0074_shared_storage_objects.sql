SET search_path TO commerce, public;

CREATE TABLE storage_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_provider text NOT NULL CHECK (storage_provider IN ('s3','minio')),
  bucket text NOT NULL,
  object_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (storage_provider,bucket,object_key)
);

INSERT INTO storage_objects(storage_provider,bucket,object_key)
SELECT DISTINCT storage_provider,bucket,object_key FROM assets;
ALTER TABLE assets ADD COLUMN storage_object_id uuid REFERENCES storage_objects(id);
UPDATE assets a SET storage_object_id=o.id FROM storage_objects o
WHERE (a.storage_provider,a.bucket,a.object_key)=(o.storage_provider,o.bucket,o.object_key);
ALTER TABLE assets ALTER COLUMN storage_object_id SET NOT NULL;
ALTER TABLE assets DROP CONSTRAINT assets_storage_provider_bucket_object_key_key;
CREATE UNIQUE INDEX assets_workspace_storage_object_active_idx
ON assets(workspace_id,storage_object_id) WHERE deleted_at IS NULL;
CREATE INDEX assets_storage_object_idx ON assets(storage_object_id);

-- Keep tenant-scoped readers compatible with the canonical object identity.
CREATE FUNCTION bind_asset_storage_object() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE object_id uuid;
BEGIN
  IF TG_OP='UPDATE' AND
    (NEW.storage_provider,NEW.bucket,NEW.object_key) IS DISTINCT FROM (OLD.storage_provider,OLD.bucket,OLD.object_key)
    AND EXISTS (SELECT 1 FROM assets WHERE storage_object_id=OLD.storage_object_id AND id<>OLD.id) THEN
    RAISE EXCEPTION 'Shared storage objects are immutable';
  END IF;
  INSERT INTO storage_objects(storage_provider,bucket,object_key)
  VALUES(NEW.storage_provider,NEW.bucket,NEW.object_key)
  ON CONFLICT(storage_provider,bucket,object_key) DO NOTHING;
  SELECT id INTO object_id FROM storage_objects
  WHERE (storage_provider,bucket,object_key)=(NEW.storage_provider,NEW.bucket,NEW.object_key);
  NEW.storage_object_id := object_id;
  RETURN NEW;
END $$;
CREATE TRIGGER assets_bind_storage_object BEFORE INSERT OR UPDATE OF storage_provider,bucket,object_key,storage_object_id
ON assets FOR EACH ROW EXECUTE FUNCTION bind_asset_storage_object();

CREATE UNIQUE INDEX video_materials_shared_reference_active_idx
ON video_materials(workspace_id,(metadata->>'sharedMaterialId'))
WHERE metadata->>'storageReuse'='shared_reference' AND metadata->>'archivedAt' IS NULL;
