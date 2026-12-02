SET search_path TO commerce, public;

-- Queuing a download does not make a collected link an approved video asset.
ALTER TABLE video_materials DROP CONSTRAINT video_material_asset_or_source_link;
ALTER TABLE video_materials ADD CONSTRAINT video_material_asset_or_source_link CHECK (
  asset_id IS NOT NULL OR (
    review_status = 'pending'
    AND COALESCE(metadata->>'downloadStatus', '') IN ('link_only', 'queued', 'downloading', 'failed')
    AND COALESCE(metadata->>'sourceUrl', '') ~ '^https?://'
  )
);

CREATE INDEX video_download_auto_archive_source ON video_download_jobs(workspace_id, source_id, status);
