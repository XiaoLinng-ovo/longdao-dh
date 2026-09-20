SET search_path TO commerce, public;

-- 订单增量同步游标与最近同步时间。平台订单采用 updated_since + cursor 的增量拉取，
-- 游标只保存最近一次成功同步的位置，失败时不推进，保证可重放。
ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS order_sync_cursor text;
ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS order_synced_at timestamptz;

CREATE INDEX IF NOT EXISTS platform_connections_order_sync_idx
  ON platform_connections (workspace_id, platform_code, order_synced_at DESC);

-- 订单归因窗口的可配置口径。缺省遵循设计文档：点击 7 天、曝光 1 天。
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS attribution_click_window_days integer NOT NULL DEFAULT 7;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS attribution_view_window_days integer NOT NULL DEFAULT 1;

ALTER TABLE workspaces DROP CONSTRAINT IF EXISTS workspaces_attribution_window_check;
ALTER TABLE workspaces ADD CONSTRAINT workspaces_attribution_window_check
  CHECK (attribution_click_window_days BETWEEN 0 AND 90 AND attribution_view_window_days BETWEEN 0 AND 30);
