SET search_path TO commerce, public;

ALTER TABLE selection_snapshot_items
  ADD COLUMN archive_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN archive_next_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN archive_lease uuid,
  ADD COLUMN archive_lease_until timestamptz;
CREATE INDEX snapshot_image_archive_queue ON selection_snapshot_items(archive_next_at,created_at)
  WHERE archive_status='pending';
CREATE INDEX resource_sources_snapshot ON resource_item_sources(workspace_id,user_id,source_id)
  WHERE source_type='snapshot' AND revoked_at IS NULL;
