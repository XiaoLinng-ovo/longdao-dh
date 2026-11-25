SET search_path TO commerce, public;

ALTER TABLE generation_tasks
  ADD COLUMN execution_token uuid,
  ADD COLUMN execution_heartbeat_at timestamptz,
  ADD COLUMN execution_recoveries integer NOT NULL DEFAULT 0,
  ADD COLUMN input_snapshot jsonb;

CREATE INDEX generation_tasks_interrupted_execution
  ON generation_tasks (execution_heartbeat_at, updated_at) WHERE status = 'running';
