SET search_path TO commerce, public;

ALTER TABLE platform_smtp_settings
  ADD COLUMN IF NOT EXISTS sender_name text NOT NULL DEFAULT '';
