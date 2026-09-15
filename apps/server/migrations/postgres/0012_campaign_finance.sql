SET search_path TO commerce, public;

CREATE TABLE IF NOT EXISTS ad_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  platform text NOT NULL,
  external_account_id text NOT NULL,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','revoked')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform, external_account_id)
);

CREATE TABLE IF NOT EXISTS campaign_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  campaign_id uuid NOT NULL REFERENCES campaigns(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  source text NOT NULL DEFAULT 'internal',
  status text NOT NULL DEFAULT 'estimated' CHECK (status IN ('realtime','delayed','estimated','final')),
  captured_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, period_start, period_end)
);

CREATE TABLE IF NOT EXISTS budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  campaign_id uuid NOT NULL REFERENCES campaigns(id),
  channel text NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  spent numeric(18,2) NOT NULL DEFAULT 0 CHECK (spent >= 0),
  start_at timestamptz,
  end_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS budgets_campaign_idx ON budgets (campaign_id);
CREATE INDEX IF NOT EXISTS campaign_metrics_campaign_idx ON campaign_metrics (campaign_id, period_start);
