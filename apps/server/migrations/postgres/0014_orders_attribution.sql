SET search_path TO commerce, public;

CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  platform text NOT NULL,
  external_order_id text NOT NULL,
  product_id uuid REFERENCES products(id),
  campaign_id uuid REFERENCES campaigns(id),
  amount numeric(18,2) NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'CNY',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','refunded','partial_refund','cancelled')),
  refund_amount numeric(18,2) NOT NULL DEFAULT 0,
  ordered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform, external_order_id)
);

CREATE TABLE IF NOT EXISTS attribution_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  campaign_id uuid REFERENCES campaigns(id),
  video_material_id uuid REFERENCES video_materials(id),
  click_window_days integer NOT NULL DEFAULT 7,
  view_window_days integer NOT NULL DEFAULT 1,
  attribution_type text NOT NULL DEFAULT 'click' CHECK (attribution_type IN ('click','view','manual','unknown')),
  attributed_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, attribution_type)
);

CREATE INDEX IF NOT EXISTS orders_workspace_idx ON orders (workspace_id, ordered_at DESC);
CREATE INDEX IF NOT EXISTS orders_campaign_idx ON orders (campaign_id);
CREATE INDEX IF NOT EXISTS attribution_campaign_idx ON attribution_records (campaign_id);
CREATE INDEX IF NOT EXISTS attribution_video_idx ON attribution_records (video_material_id);
