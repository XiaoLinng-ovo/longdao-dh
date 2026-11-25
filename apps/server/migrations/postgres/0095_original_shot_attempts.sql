SET search_path TO commerce, public;

CREATE TABLE original_shot_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shot_id uuid NOT NULL REFERENCES fission_original_shots(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','submitting','unknown','queued','in_progress','completed','failed','cancelled','stored')),
  provider_job_id text,
  asset_id uuid REFERENCES assets(id),
  request_snapshot jsonb,
  error_code text,
  error_message text,
  upstream_request_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(shot_id,attempt_number)
);

ALTER TABLE fission_original_shots ADD COLUMN current_attempt_id uuid REFERENCES original_shot_attempts(id);
INSERT INTO original_shot_attempts(id,shot_id,attempt_number,status,provider_job_id,asset_id,created_at,updated_at)
SELECT id,id,1,CASE WHEN asset_id IS NOT NULL THEN 'stored' ELSE 'unknown' END,provider_job_id,asset_id,created_at,updated_at
FROM fission_original_shots;
UPDATE fission_original_shots SET current_attempt_id=id;
CREATE INDEX original_shot_attempts_provider_idx ON original_shot_attempts(provider_job_id);

CREATE TABLE original_shot_retry_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id),
  retry_count integer NOT NULL,
  plan jsonb NOT NULL,
  committed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
