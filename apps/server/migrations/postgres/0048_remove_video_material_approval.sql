SET search_path TO commerce, public;

-- Auto-approve only materials with a fully ingested video object.
UPDATE video_materials vm
   SET review_status = 'approved', updated_at = now()
  FROM assets a
 WHERE vm.asset_id = a.id
   AND vm.workspace_id = a.workspace_id
   AND vm.review_status = 'pending'
   AND a.status = 'ready'
   AND a.deleted_at IS NULL
   AND a.byte_size > 0
   AND a.mime_type LIKE 'video/%'
   AND a.bucket IS NOT NULL
   AND a.object_key IS NOT NULL
   AND COALESCE((a.metadata->>'requiresIngest')::boolean, false) = false
   AND COALESCE((vm.metadata->>'requiresIngest')::boolean, false) = false;

ALTER TABLE video_materials ALTER COLUMN review_status SET DEFAULT 'approved';
