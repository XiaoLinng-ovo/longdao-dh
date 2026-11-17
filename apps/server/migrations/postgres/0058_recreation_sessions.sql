CREATE TABLE recreation_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  created_by uuid NOT NULL REFERENCES users(id),
  name text NOT NULL,
  appearance text NOT NULL,
  facts jsonb NOT NULL DEFAULT '[]'::jsonb,
  prohibited_claims text NOT NULL,
  image_asset_ids uuid[] NOT NULL DEFAULT '{}',
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX recreation_sessions_workspace_created
  ON recreation_sessions(workspace_id, created_by, created_at DESC);

ALTER TABLE fission_batches
  ADD COLUMN recreation_session_id uuid REFERENCES recreation_sessions(id);
