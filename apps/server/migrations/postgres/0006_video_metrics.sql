SET search_path TO commerce, public;

ALTER TABLE video_materials ADD COLUMN IF NOT EXISTS views integer NOT NULL DEFAULT 0 CHECK (views >= 0);
ALTER TABLE video_materials ADD COLUMN IF NOT EXISTS conversion_rate numeric(8,3) NOT NULL DEFAULT 0 CHECK (conversion_rate >= 0);
ALTER TABLE video_materials ADD COLUMN IF NOT EXISTS duration_seconds integer NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0);
