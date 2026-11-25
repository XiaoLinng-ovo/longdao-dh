CREATE TABLE IF NOT EXISTS native_speech_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  asset_id uuid NOT NULL REFERENCES assets(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  receipt_key text NOT NULL CHECK (receipt_key ~ '^[a-f0-9]{64}$'),
  reviewed_by uuid NOT NULL REFERENCES users(id),
  note text NOT NULL CHECK (length(trim(note)) BETWEEN 2 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS native_speech_reviews_active_key ON native_speech_reviews(workspace_id,asset_id,receipt_key) WHERE revoked_at IS NULL;
