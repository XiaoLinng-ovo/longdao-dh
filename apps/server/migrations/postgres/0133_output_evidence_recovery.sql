CREATE TABLE output_evidence_recovery_runs (
  candidate_id uuid PRIMARY KEY REFERENCES generation_output_candidates(id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  owner_token uuid NOT NULL,
  deadline_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','blocked')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE output_evidence_recovery_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES output_evidence_recovery_runs(candidate_id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  shot_index integer NOT NULL CHECK (shot_index > 0),
  binding text NOT NULL CHECK (binding ~ '^[a-f0-9]{64}$'),
  owner_token uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed','unknown-execution')),
  result jsonb,
  error_code text,
  provider_request_id text,
  provider_usage jsonb,
  cost_amount numeric,
  cost_currency text,
  source_request_id uuid REFERENCES output_evidence_recovery_requests(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (candidate_id,shot_index)
);
CREATE INDEX output_evidence_recovery_scope ON output_evidence_recovery_requests(workspace_id,candidate_id);
