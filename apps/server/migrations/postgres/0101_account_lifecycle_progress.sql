ALTER TABLE account_lifecycle_jobs
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN notification_state text NOT NULL DEFAULT 'pending'
    CHECK (notification_state IN ('pending','submitting','submitted','failed','unknown','expired')),
  ADD COLUMN submission_token uuid,
  ADD COLUMN submission_started_at timestamptz;
CREATE INDEX account_lifecycle_jobs_user_kind ON account_lifecycle_jobs(user_id,kind);

-- Legacy failed mail may already have been accepted before its transaction failed.
UPDATE account_lifecycle_jobs SET notification_state=CASE
  WHEN status='done' THEN 'submitted'
  WHEN last_error='ACCOUNT_NOTIFICATION_EXPIRED' THEN 'expired'
  ELSE 'unknown' END,
  status=CASE WHEN status='done' THEN 'done' ELSE 'failed' END,
  last_error=CASE WHEN status='done' THEN NULL WHEN last_error='ACCOUNT_NOTIFICATION_EXPIRED' THEN last_error ELSE 'ACCOUNT_NOTIFICATION_UNKNOWN' END
WHERE kind='notification';

CREATE TABLE account_lifecycle_checkpoints (
  job_id uuid NOT NULL REFERENCES account_lifecycle_jobs(id),
  step text NOT NULL CHECK (step IN ('identity_closed','completion_handled')),
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(job_id,step)
);

CREATE TABLE account_cleanup_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  scope text NOT NULL CHECK (scope IN ('historical_logs','external_records','backups','legacy_identity')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','resolved')),
  outcome text CHECK (outcome IN ('cleaned','retained','no_records')),
  evidence_ref text CHECK (evidence_ref ~ '^[A-Za-z0-9][A-Za-z0-9_/-]{2,79}$'),
  revision integer NOT NULL DEFAULT 0,
  resolved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE(user_id,scope)
);
INSERT INTO account_cleanup_reviews(user_id,scope)
SELECT u.id,s.scope FROM users u
CROSS JOIN (VALUES ('historical_logs'),('external_records'),('backups')) s(scope)
WHERE u.lifecycle_status IN ('closure_pending','closed') ON CONFLICT DO NOTHING;
INSERT INTO account_cleanup_reviews(user_id,scope)
SELECT u.id,'legacy_identity' FROM users u WHERE u.lifecycle_status='closed'
AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.action='account.identity.cleaned'
  AND a.resource_type='user' AND a.resource_id=u.id AND a.details->>'version'='1')
ON CONFLICT DO NOTHING;
