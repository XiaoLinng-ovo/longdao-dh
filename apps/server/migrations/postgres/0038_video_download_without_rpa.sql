SET search_path TO commerce, public;
ALTER TABLE video_download_jobs DROP CONSTRAINT video_download_jobs_mode_check;
ALTER TABLE video_download_jobs ADD CONSTRAINT video_download_jobs_mode_check CHECK(mode IN ('direct','browser','resolve'));
ALTER TABLE video_download_jobs ADD COLUMN download_url text;
-- Preserve active leases and source attribution while retiring the browser queue.
UPDATE video_download_jobs SET mode='resolve',
 status=CASE WHEN status='awaiting_rpa' THEN 'queued' ELSE status END,
 updated_at=now() WHERE mode='browser';
