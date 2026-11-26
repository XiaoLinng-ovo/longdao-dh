CREATE TABLE generation_diagnostics (
  task_id uuid PRIMARY KEY REFERENCES generation_tasks(id),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','resolved','deferred')),
  assignee_id uuid REFERENCES users(id),
  version integer NOT NULL DEFAULT 0,
  task_revision text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE generation_diagnostic_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  actor_id uuid NOT NULL REFERENCES users(id),
  request_key uuid NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','processing','resolved','deferred')),
  assignee_id uuid REFERENCES users(id),
  note text NOT NULL,
  task_revision text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(task_id,request_key)
);
CREATE INDEX generation_diagnostic_events_task ON generation_diagnostic_events(task_id,created_at);
CREATE INDEX generation_tasks_diagnostics_updated ON generation_tasks(updated_at DESC,id DESC);
