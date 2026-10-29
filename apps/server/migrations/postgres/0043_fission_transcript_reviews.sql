SET search_path TO commerce, public;
CREATE TABLE fission_transcript_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  analysis_task_id uuid NOT NULL REFERENCES generation_tasks(id) ON DELETE CASCADE,
  analysis_version_id uuid NOT NULL REFERENCES generation_versions(id) ON DELETE CASCADE,
  transcript jsonb NOT NULL,
  confirmed_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX fission_transcript_reviews_latest ON fission_transcript_reviews(workspace_id,analysis_task_id,analysis_version_id,created_at DESC);
