SET search_path TO commerce, public;

ALTER TABLE generation_output_candidates ADD COLUMN private_media_expired_at timestamptz;
ALTER TABLE generation_output_candidates ADD COLUMN retention_checked_at timestamptz;
CREATE INDEX generation_output_candidates_expiration ON generation_output_candidates(retention_checked_at NULLS FIRST,created_at,id) WHERE private_media_expired_at IS NULL AND published_asset_id IS NOT NULL;
