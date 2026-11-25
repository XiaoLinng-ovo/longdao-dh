SET search_path TO commerce, public;

CREATE TABLE generation_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  category text NOT NULL CHECK(category IN ('billing','generation','partial','playback','content','other')),
  description text NOT NULL CHECK(length(description) BETWEEN 5 AND 3000),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','needs-info','awaiting-confirmation','resolved','rejected','withdrawn')),
  version integer NOT NULL DEFAULT 1,
  assignee_id uuid REFERENCES users(id),
  evidence jsonb NOT NULL DEFAULT '{}',
  request_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,request_key)
);
CREATE UNIQUE INDEX generation_appeals_open ON generation_appeals(user_id,task_id)
  WHERE status NOT IN ('resolved','rejected','withdrawn');
CREATE INDEX generation_appeals_queue ON generation_appeals(status,updated_at DESC);
CREATE TABLE appeal_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appeal_id uuid NOT NULL REFERENCES generation_appeals(id),
  actor_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL,
  public boolean NOT NULL DEFAULT true,
  message text NOT NULL,
  request_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(appeal_id,actor_id,request_key)
);
CREATE TABLE appeal_evidence_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appeal_id uuid NOT NULL REFERENCES generation_appeals(id),
  captured_by uuid NOT NULL REFERENCES users(id),
  evidence jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE appeal_attachments (
  appeal_id uuid NOT NULL REFERENCES generation_appeals(id),
  event_id uuid NOT NULL REFERENCES appeal_events(id),
  asset_id uuid NOT NULL REFERENCES assets(id),
  PRIMARY KEY(event_id,asset_id)
);
CREATE TABLE user_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  event_id uuid NOT NULL REFERENCES appeal_events(id),
  appeal_id uuid NOT NULL REFERENCES generation_appeals(id),
  title text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,event_id)
);
CREATE INDEX user_notifications_inbox ON user_notifications(user_id,created_at DESC);
-- Manual evidence only until the compute platform's ledger protocol is integrated.
CREATE TABLE compute_usage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appeal_id uuid NOT NULL REFERENCES generation_appeals(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  attempt_key text NOT NULL,
  compute_account text NOT NULL,
  provider_job_id text NOT NULL,
  ledger_id text NOT NULL,
  amount numeric(20,6) NOT NULL CHECK(amount>=0),
  unit text NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','not-charged','charged')),
  evidence_reference text NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  verified_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(compute_account,ledger_id)
);
CREATE TABLE appeal_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appeal_id uuid NOT NULL REFERENCES generation_appeals(id),
  usage_id uuid NOT NULL REFERENCES compute_usage_records(id),
  request_key uuid NOT NULL UNIQUE,
  amount numeric(20,6) NOT NULL CHECK(amount>0),
  status text NOT NULL CHECK(status IN ('pending','completed','failed')),
  external_reference text,
  note text NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  updated_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX appeal_adjustment_external ON appeal_adjustments(external_reference) WHERE status='completed';
CREATE TABLE generation_anomalies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  reason text NOT NULL CHECK(reason IN ('failed-with-charge','partial-stalled','possible-duplicate-charge')),
  detected_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(task_id,reason)
);

