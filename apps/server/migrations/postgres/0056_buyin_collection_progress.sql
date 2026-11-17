SET search_path TO commerce, public;

-- One cursor per workspace makes the collector advance through the fixed
-- primary-category order without relying on browser state.
CREATE TABLE buyin_collection_progress (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  config_signature text NOT NULL,
  next_index integer NOT NULL DEFAULT 0 CHECK (next_index >= 0),
  completed_count integer NOT NULL DEFAULT 0 CHECK (completed_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
