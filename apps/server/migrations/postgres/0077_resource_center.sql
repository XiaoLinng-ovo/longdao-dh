SET search_path TO commerce, public;

ALTER TABLE generation_tasks ADD CONSTRAINT generation_tasks_workspace_identity UNIQUE (workspace_id,id);

CREATE TABLE resource_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('image','video','ai-video')),
  canonical_key text NOT NULL,
  asset_id uuid REFERENCES assets(id) ON DELETE CASCADE,
  material_id uuid REFERENCES video_materials(id) ON DELETE SET NULL,
  generation_task_id uuid REFERENCES generation_tasks(id) ON DELETE CASCADE,
  variant_index integer CHECK (variant_index > 0),
  subtype text,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,canonical_key),
  UNIQUE (workspace_id,id),
  FOREIGN KEY (workspace_id,asset_id) REFERENCES assets(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,generation_task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX resource_items_asset ON resource_items(workspace_id,asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX resource_items_category ON resource_items(workspace_id,category,created_at DESC,id);

CREATE TABLE resource_item_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('upload','manual','favorite','like','snapshot','generation')),
  source_id uuid NOT NULL,
  source_slot text NOT NULL DEFAULT '',
  source_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  FOREIGN KEY (workspace_id,resource_id) REFERENCES resource_items(workspace_id,id) ON DELETE CASCADE,
  UNIQUE (workspace_id,user_id,source_type,source_id,source_slot)
);
CREATE INDEX resource_sources_personal ON resource_item_sources(workspace_id,user_id,resource_id) WHERE revoked_at IS NULL;

CREATE TABLE resource_user_state (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  title_override text CHECK (length(title_override) BETWEEN 1 AND 200),
  hidden_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,user_id,resource_id),
  FOREIGN KEY (workspace_id,resource_id) REFERENCES resource_items(workspace_id,id) ON DELETE CASCADE
);

CREATE TABLE video_likes (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES video_materials(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,user_id,material_id)
);

CREATE TABLE selection_snapshot_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL REFERENCES selection_snapshots(id) ON DELETE CASCADE,
  product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  product_snapshot jsonb NOT NULL,
  image_asset_id uuid REFERENCES assets(id) ON DELETE SET NULL,
  source_slot text NOT NULL,
  archive_status text NOT NULL DEFAULT 'pending' CHECK (archive_status IN ('pending','ready','failed','missing')),
  archive_error text,
  historical_backfill boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_id,source_slot)
);
