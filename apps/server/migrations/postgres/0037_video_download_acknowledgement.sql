ALTER TABLE video_download_batches ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz;
