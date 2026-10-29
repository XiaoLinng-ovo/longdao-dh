CREATE TABLE fission_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  created_by uuid NOT NULL REFERENCES users(id),
  request_key text NOT NULL,
  selection_key text NOT NULL,
  paused boolean NOT NULL DEFAULT false,
  stopped boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,created_by,request_key), UNIQUE(id,workspace_id)
);
CREATE INDEX fission_batches_restore ON fission_batches(workspace_id,created_by,selection_key,created_at DESC);
CREATE TABLE fission_batch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  source_video_id uuid NOT NULL REFERENCES video_materials(id),
  product_id uuid REFERENCES products(id),
  position integer NOT NULL CHECK(position>=0),
  variant_count integer NOT NULL DEFAULT 1 CHECK(variant_count BETWEEN 1 AND 100),
  revision integer NOT NULL DEFAULT 1,
  draft jsonb NOT NULL DEFAULT '{}'::jsonb,
  storyboard_confirmation text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(batch_id,source_video_id), UNIQUE(batch_id,position), UNIQUE(id,batch_id,workspace_id),
  FOREIGN KEY(batch_id,workspace_id) REFERENCES fission_batches(id,workspace_id)
);
CREATE TABLE fission_batch_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  request_key text NOT NULL,
  stage text NOT NULL CHECK(stage IN ('prepare','storyboard','generate')),
  specifications jsonb NOT NULL,
  committed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(batch_id,request_key),
  FOREIGN KEY(batch_id,workspace_id) REFERENCES fission_batches(id,workspace_id)
);
CREATE TABLE fission_batch_tasks (
  task_id uuid PRIMARY KEY REFERENCES generation_tasks(id),
  batch_id uuid NOT NULL,
  item_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  stage text NOT NULL CHECK(stage IN ('analysis','transcript','storyboard','generate')),
  variant integer NOT NULL DEFAULT 0,
  revision integer NOT NULL,
  dispatched boolean NOT NULL DEFAULT false,
  FOREIGN KEY(item_id,batch_id,workspace_id) REFERENCES fission_batch_items(id,batch_id,workspace_id),
  UNIQUE(item_id,stage,variant,revision)
);
CREATE INDEX fission_batch_tasks_dispatch ON fission_batch_tasks(batch_id,dispatched);
