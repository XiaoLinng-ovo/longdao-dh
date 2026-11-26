ALTER TABLE users
  ADD COLUMN lifecycle_status text NOT NULL DEFAULT 'active'
    CHECK (lifecycle_status IN ('active','closure_pending','closed')),
  ADD COLUMN closure_requested_at timestamptz,
  ADD COLUMN closed_at timestamptz;

ALTER TABLE registration_email_verification_codes
  DROP CONSTRAINT registration_email_verification_codes_purpose_check,
  ADD CONSTRAINT registration_email_verification_codes_purpose_check
    CHECK (purpose IN ('registration','email_change','password_change','password_reset','account_closure'));

-- Account-only users have no workspace: the tenant outbox cannot represent these jobs.
CREATE TABLE account_lifecycle_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('closure','notification','access_cleanup')),
  payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','failed')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX account_lifecycle_jobs_pending ON account_lifecycle_jobs(available_at)
  WHERE status IN ('pending','failed');

CREATE TABLE account_governance_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  workspace_id uuid REFERENCES workspaces(id),
  kind text NOT NULL CHECK (kind IN ('leave_assistance','enterprise_takeover','closure_review')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolution text,
  resolved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE UNIQUE INDEX account_governance_cases_open ON account_governance_cases(user_id,kind,COALESCE(workspace_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE status='open';

CREATE TABLE account_lifecycle_commands (
  actor_id uuid NOT NULL REFERENCES users(id),
  command_key text NOT NULL,
  fingerprint text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor_id,command_key)
);

CREATE FUNCTION enforce_task_account_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_by IS NOT NULL AND (TG_OP='INSERT' OR (NEW.status='queued' AND OLD.status<>'queued')) THEN
    PERFORM 1 FROM users u LEFT JOIN user_access_policies p ON p.user_id=u.id
      WHERE u.id=NEW.created_by AND u.lifecycle_status='active'
      AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true) FOR SHARE OF u;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_ACCESS_REVOKED' USING ERRCODE='42501'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER generation_task_account_lifecycle BEFORE INSERT OR UPDATE OF status ON generation_tasks
  FOR EACH ROW EXECUTE FUNCTION enforce_task_account_lifecycle();
