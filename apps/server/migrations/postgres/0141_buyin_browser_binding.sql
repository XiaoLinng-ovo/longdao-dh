SET search_path TO commerce, public;

CREATE TABLE buyin_browser_binding (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL UNIQUE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  browser_key text NOT NULL CHECK (browser_key ~ '^[0-9a-f]{64}$')
);
