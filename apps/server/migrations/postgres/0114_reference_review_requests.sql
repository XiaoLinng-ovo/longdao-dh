SET search_path TO commerce, public;

CREATE TABLE reference_review_runs (
  task_id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  binding text NOT NULL CHECK(binding ~ '^[0-9a-f]{64}$'),
  observed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,task_id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE
);

CREATE TABLE reference_review_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  phase text NOT NULL CHECK(phase IN ('initial','repaired')),
  stage text NOT NULL CHECK(stage IN ('lookup','model')),
  input_binding text NOT NULL CHECK(input_binding ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK(status IN ('running','succeeded','failed','unknown-execution')),
  owner_token uuid NOT NULL,
  result jsonb,
  error_code text,
  provider_request_id text,
  cost_amount numeric CHECK(cost_amount>=0),
  cost_currency text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE(task_id,phase,stage),
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES reference_review_runs(workspace_id,task_id) ON DELETE CASCADE
);
CREATE INDEX reference_review_requests_scope ON reference_review_requests(workspace_id,task_id,status);
