SET search_path TO commerce, public;

-- A collected video ID can exist before its downloaded media file is imported.
ALTER TABLE video_materials DROP CONSTRAINT video_material_asset_or_source_link;
ALTER TABLE video_materials ADD CONSTRAINT video_material_asset_or_source_link CHECK (
  asset_id IS NOT NULL OR (
    review_status = 'pending'
    AND (
      (
        COALESCE(metadata->>'downloadStatus', '') IN ('link_only', 'queued', 'downloading', 'failed')
        AND COALESCE(metadata->>'sourceUrl', '') ~ '^https?://'
      )
      OR (
        COALESCE(metadata->>'downloadStatus', '') = 'link_only'
        AND metadata->>'collectionFormat' = 'buyin-csv-v1'
        AND COALESCE(metadata->>'sourceVideoId', '') ~ '^[0-9]{10,25}$'
        AND COALESCE(metadata->>'sourceUrl', '') = ''
      )
    )
  )
);
