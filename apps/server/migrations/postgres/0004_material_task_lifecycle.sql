SET search_path TO commerce, public;

ALTER TABLE products ADD CONSTRAINT products_workspace_id_unique UNIQUE (workspace_id, id);
ALTER TABLE assets ADD CONSTRAINT assets_workspace_id_unique UNIQUE (workspace_id, id);
ALTER TABLE video_materials ADD CONSTRAINT videos_workspace_id_unique UNIQUE (workspace_id, id);
ALTER TABLE video_materials ADD CONSTRAINT videos_product_tenant_fk FOREIGN KEY (workspace_id, product_id) REFERENCES products(workspace_id, id);
ALTER TABLE video_materials ADD CONSTRAINT videos_asset_tenant_fk FOREIGN KEY (workspace_id, asset_id) REFERENCES assets(workspace_id, id);

ALTER TABLE generation_tasks ADD COLUMN product_id uuid;
ALTER TABLE generation_tasks ADD COLUMN video_id uuid;
ALTER TABLE generation_tasks ADD COLUMN created_by uuid REFERENCES users(id);
ALTER TABLE generation_tasks ADD COLUMN retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0);
ALTER TABLE generation_tasks ADD CONSTRAINT tasks_product_tenant_fk FOREIGN KEY (workspace_id, product_id) REFERENCES products(workspace_id, id);
ALTER TABLE generation_tasks ADD CONSTRAINT tasks_video_tenant_fk FOREIGN KEY (workspace_id, video_id) REFERENCES video_materials(workspace_id, id);
ALTER TABLE generation_tasks ADD CONSTRAINT tasks_input_tenant_fk FOREIGN KEY (workspace_id, input_asset_id) REFERENCES assets(workspace_id, id);
ALTER TABLE generation_tasks ADD CONSTRAINT tasks_output_tenant_fk FOREIGN KEY (workspace_id, output_asset_id) REFERENCES assets(workspace_id, id);
CREATE INDEX tasks_product_idx ON generation_tasks(workspace_id, product_id);
CREATE INDEX videos_product_idx ON video_materials(workspace_id, product_id);

CREATE TABLE generation_task_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL CHECK (action IN ('created', 'cancelled', 'retried')),
  from_status text,
  to_status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_events_task_idx ON generation_task_events(task_id, created_at, id);
