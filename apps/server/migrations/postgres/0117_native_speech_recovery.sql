SET search_path TO commerce, public;

CREATE TABLE native_speech_recovery_runs (
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  binding text NOT NULL CHECK(binding ~ '^[a-f0-9]{64}$'),
  secondary_selection jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(task_id,asset_id),
  UNIQUE(workspace_id,task_id,asset_id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE native_speech_recovery_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('primary','secondary')),
  request_key text NOT NULL CHECK(request_key ~ '^[a-f0-9]{64}$'),
  source_request_id uuid,
  model text NOT NULL,
  model_revision text,
  status text NOT NULL CHECK(status IN ('running','succeeded','failed','unknown-execution')),
  transcript jsonb,
  error_code text,
  owner_token uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE(task_id,asset_id,kind),
  UNIQUE(task_id,request_key),
  FOREIGN KEY(workspace_id,task_id,asset_id) REFERENCES native_speech_recovery_runs(workspace_id,task_id,asset_id) ON DELETE CASCADE
);
CREATE INDEX native_speech_recovery_scope ON native_speech_recovery_requests(workspace_id,task_id,status);
