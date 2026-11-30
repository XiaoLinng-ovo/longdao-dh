SET search_path TO commerce, public;

CREATE TABLE generation_creative_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  variant_index integer NOT NULL CHECK(variant_index BETWEEN 1 AND 100),
  stage text NOT NULL CHECK(stage IN ('concept','script','audit')),
  binding text NOT NULL,
  request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK(status IN ('running','succeeded','failed','unknown-execution')),
  owner_token uuid NOT NULL,
  result jsonb,
  error_code text,
  provider_request_id text,
  cost_amount numeric CHECK(cost_amount >= 0),
  cost_currency text,
  source_request_id uuid,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE(task_id,variant_index,stage,request_hash),
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,source_request_id) REFERENCES generation_creative_requests(workspace_id,id) ON DELETE SET NULL (source_request_id)
);
CREATE INDEX generation_creative_requests_scope ON generation_creative_requests(workspace_id,task_id,variant_index,stage);
