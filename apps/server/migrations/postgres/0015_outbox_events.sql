SET search_path TO commerce, public;

-- Transactional outbox used by asynchronous tasks and integrations.
CREATE TABLE IF NOT EXISTS outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  topic text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','failed','dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  dispatch_key text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (workspace_id, topic, idempotency_key)
);

CREATE INDEX IF NOT EXISTS outbox_events_dispatch_idx
  ON outbox_events (workspace_id, topic, status, available_at)
  WHERE status IN ('pending','failed');