SET search_path TO commerce, public;

-- Keep platform sync state independent from the business campaign status.
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS sync_status text NOT NULL DEFAULT 'synced'
  CHECK (sync_status IN ('synced','syncing','failed','unknown'));
CREATE INDEX IF NOT EXISTS campaigns_sync_status_idx ON campaigns (workspace_id, sync_status);

-- Allow the newly added lifecycle command events (withdraw/fail).
ALTER TABLE campaign_events DROP CONSTRAINT IF EXISTS campaign_events_action_check;
ALTER TABLE campaign_events ADD CONSTRAINT campaign_events_action_check CHECK (action IN (
  'created','submitted','approved','rejected','launched','paused','resumed','completed','withdrawn','failed'
));
