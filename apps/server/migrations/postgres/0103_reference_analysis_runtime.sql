SET search_path TO commerce, public;

ALTER TABLE enterprise_speech_jobs ADD COLUMN request_key text;
CREATE INDEX enterprise_speech_jobs_request_key ON enterprise_speech_jobs(workspace_id,request_key) WHERE request_key IS NOT NULL;

CREATE TABLE reference_analysis_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL UNIQUE REFERENCES generation_tasks(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  binding text NOT NULL,
  policy jsonb NOT NULL,
  audio_plan jsonb,
  duration_seconds double precision NOT NULL CHECK(duration_seconds > 0 AND duration_seconds <= 600),
  owner_token uuid NOT NULL,
  deadline_at timestamptz NOT NULL,
  lease_until timestamptz NOT NULL,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  last_progress_at timestamptz NOT NULL DEFAULT now(),
  quality_status text NOT NULL DEFAULT 'not-assessed' CHECK(quality_status IN ('not-assessed','qualified','qualified-with-warnings','insufficient')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,workspace_id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE
);

CREATE TABLE reference_analysis_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('audio','visual','repair')),
  chunk_key text NOT NULL,
  start_seconds double precision NOT NULL CHECK(start_seconds >= 0),
  end_seconds double precision NOT NULL,
  input_start_seconds double precision NOT NULL CHECK(input_start_seconds >= 0),
  input_end_seconds double precision NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','succeeded','failed','unknown-execution')),
  owner_token uuid,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  result jsonb,
  error_code text,
  safe_after timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  queue_ms integer NOT NULL DEFAULT 0 CHECK(queue_ms >= 0),
  inference_ms integer NOT NULL DEFAULT 0 CHECK(inference_ms >= 0),
  FOREIGN KEY(run_id,workspace_id) REFERENCES reference_analysis_runs(id,workspace_id) ON DELETE CASCADE,
  UNIQUE(run_id,kind,chunk_key),
  CHECK(end_seconds > start_seconds AND input_start_seconds <= start_seconds AND input_end_seconds >= end_seconds)
);

CREATE INDEX reference_analysis_chunks_resume ON reference_analysis_chunks(run_id,status);
CREATE INDEX reference_analysis_runs_expiration ON reference_analysis_runs(deadline_at,lease_until);

CREATE TABLE reference_analysis_rollouts (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  percentage integer NOT NULL DEFAULT 0 CHECK(percentage BETWEEN 0 AND 100),
  revision integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
