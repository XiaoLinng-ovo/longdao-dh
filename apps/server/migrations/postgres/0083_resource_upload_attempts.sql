CREATE TABLE resource_upload_attempts (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id),
  operation text NOT NULL CHECK(operation IN ('asset-register','material-register')),
  attempt_id uuid NOT NULL,
  request jsonb NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,user_id,operation,attempt_id)
);
