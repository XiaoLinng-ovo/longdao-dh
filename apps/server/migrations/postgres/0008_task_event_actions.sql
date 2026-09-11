SET search_path TO commerce, public;

-- The task lifecycle now records started/completed/failed transitions; widen the
-- event action check to cover the full worker state machine.
ALTER TABLE generation_task_events DROP CONSTRAINT IF EXISTS generation_task_events_action_check;
ALTER TABLE generation_task_events ADD CONSTRAINT generation_task_events_action_check
  CHECK (action IN ('created', 'started', 'completed', 'failed', 'cancelled', 'retried'));
