SET search_path TO commerce, public;

CREATE TABLE generation_quality_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES generation_tasks(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK(stage IN ('reference','creative','compiler','output')),
  policy_version integer NOT NULL CHECK(policy_version>0),
  subject_hash text NOT NULL,
  decision text NOT NULL CHECK(decision IN ('qualified','qualified-with-warnings','insufficient','not-assessed')),
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(task_id,stage,policy_version,subject_hash),
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX generation_quality_reports_tenant ON generation_quality_reports(workspace_id,task_id,stage);
