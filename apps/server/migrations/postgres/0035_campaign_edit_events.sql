SET search_path TO commerce, public;

ALTER TABLE campaign_events DROP CONSTRAINT IF EXISTS campaign_events_action_check;
ALTER TABLE campaign_events ADD CONSTRAINT campaign_events_action_check CHECK (action IN (
  'created','submitted','approved','rejected','launched','paused','resumed','completed','withdrawn','failed',
  'auto_paused','auto_scaled','rule_evaluated','draft.updated','rules.updated'
));
