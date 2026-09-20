SET search_path TO commerce, public;

-- 平台账户级同步指标。平台连接同步不能再只写 metadata 计数。
CREATE TABLE IF NOT EXISTS platform_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  connection_id uuid NOT NULL REFERENCES platform_connections(id),
  platform_code text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  source text NOT NULL DEFAULT 'platform-sync',
  captured_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, period_start, period_end)
);

CREATE INDEX IF NOT EXISTS platform_metrics_workspace_period_idx
  ON platform_metrics (workspace_id, period_start, period_end);

CREATE INDEX IF NOT EXISTS platform_metrics_connection_idx
  ON platform_metrics (connection_id, period_start DESC);
