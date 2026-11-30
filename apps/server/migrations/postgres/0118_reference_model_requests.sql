SET search_path TO commerce, public;

CREATE TABLE reference_model_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  request_slot text NOT NULL CHECK(request_slot ~ '^(visual-[0-9]{1,2}|narrative-group-[0-9]{1,2}|narrative-global)$'),
  binding text NOT NULL CHECK(binding ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK(status IN ('running','succeeded','failed','unknown-execution')),
  owner_token uuid NOT NULL,
  result jsonb,
  error_code text,
  provider_request_id text,
  cost_amount numeric CHECK(cost_amount>=0),
  cost_currency text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE(task_id,request_slot),
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX reference_model_requests_scope ON reference_model_requests(workspace_id,task_id,status);
