SET search_path TO commerce, public;

-- System-triggered campaign rule decisions need a non-user actor and event codes.
ALTER TABLE campaign_events ALTER COLUMN actor_user_id DROP NOT NULL;
ALTER TABLE campaign_events ADD COLUMN IF NOT EXISTS actor_type text NOT NULL DEFAULT 'user'
  CHECK (actor_type IN ('user','system','platform'));
ALTER TABLE campaign_events DROP CONSTRAINT IF EXISTS campaign_events_action_check;
ALTER TABLE campaign_events ADD CONSTRAINT campaign_events_action_check CHECK (action IN (
  'created','submitted','approved','rejected','launched','paused','resumed','completed','withdrawn','failed',
  'auto_paused','auto_scaled','rule_evaluated'
));
