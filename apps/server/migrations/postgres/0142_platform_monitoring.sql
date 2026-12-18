SET search_path TO commerce, public;

CREATE TABLE platform_monitor_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  category text NOT NULL CHECK (category IN ('api','business','browser','environment','file','alert')),
  module text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','warning','error')),
  code text NOT NULL,
  stage text NOT NULL,
  task_id text,
  video_id text,
  request_id text,
  session_id text,
  message text NOT NULL,
  suggestion text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text UNIQUE
);
CREATE INDEX platform_monitor_time ON platform_monitor_events(occurred_at DESC,id DESC);
CREATE INDEX platform_monitor_task ON platform_monitor_events(task_id,occurred_at DESC);
CREATE INDEX platform_monitor_module ON platform_monitor_events(module,occurred_at DESC);
CREATE INDEX platform_monitor_error ON platform_monitor_events(code,occurred_at DESC);
CREATE INDEX platform_monitor_severity ON platform_monitor_events(severity,occurred_at DESC);
CREATE INDEX task_failure_logs_monitor_time ON task_failure_logs(occurred_at DESC,id DESC);
