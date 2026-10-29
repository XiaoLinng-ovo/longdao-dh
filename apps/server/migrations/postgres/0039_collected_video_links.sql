ALTER TABLE commerce.video_materials ALTER COLUMN asset_id DROP NOT NULL;

-- Collected source links are not downloaded, approved media assets.
ALTER TABLE commerce.video_materials ADD CONSTRAINT video_material_asset_or_source_link CHECK (
  asset_id IS NOT NULL OR (
    review_status = 'pending'
    AND COALESCE(metadata->>'downloadStatus', '') = 'link_only'
    AND COALESCE(metadata->>'sourceUrl', '') ~ '^https?://'
  )
);

CREATE UNIQUE INDEX video_materials_buyin_csv_source_idx
  ON commerce.video_materials(workspace_id, product_id, (metadata->>'sourceVideoId'))
  WHERE metadata->>'collectionFormat' = 'buyin-csv-v1';
