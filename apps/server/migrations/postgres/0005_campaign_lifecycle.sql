SET search_path TO commerce, public;

-- Campaign operational fields and cross-workspace tenant isolation.
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS video_id uuid;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS ad_account_id uuid;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS total_budget numeric(18,2) CHECK (total_budget IS NULL OR total_budget >= 0);
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS target_roi numeric(12,3) CHECK (target_roi IS NULL OR target_roi >= 0);
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS start_at timestamptz;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS end_at timestamptz;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS spend numeric(18,2) NOT NULL DEFAULT 0 CHECK (spend >= 0);
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS gmv numeric(18,2) NOT NULL DEFAULT 0 CHECK (gmv >= 0);
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES users(id);
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS reject_reason text;

-- Enforce that every tenant-scoped row can be referenced only within its own workspace.
ALTER TABLE campaigns ADD CONSTRAINT campaigns_workspace_id_unique UNIQUE (workspace_id, id);
ALTER TABLE campaigns ADD CONSTRAINT campaigns_product_tenant_fk FOREIGN KEY (workspace_id, product_id) REFERENCES products(workspace_id, id);
ALTER TABLE campaigns ADD CONSTRAINT campaigns_video_tenant_fk FOREIGN KEY (workspace_id, video_id) REFERENCES video_materials(workspace_id, id);
ALTER TABLE campaigns ADD CONSTRAINT campaigns_created_by_fk FOREIGN KEY (created_by) REFERENCES users(id);
CREATE INDEX IF NOT EXISTS campaigns_workspace_created_idx ON campaigns (workspace_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS campaign_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaigns(id),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL CHECK (action IN (
    'created','submitted','approved','rejected','launched','paused','resumed','completed')),
  from_status text,
  to_status text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS campaign_events_campaign_idx ON campaign_events (campaign_id, created_at, id);
