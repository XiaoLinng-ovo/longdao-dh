ALTER TABLE fission_batches
  ADD COLUMN title text NOT NULL DEFAULT '',
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN copied_from_batch_id uuid REFERENCES fission_batches(id);

CREATE INDEX fission_batches_history ON fission_batches(workspace_id,created_by,updated_at DESC,id);

-- Reuse upstream results by reference; never duplicate paid jobs or billing state.
CREATE TABLE fission_batch_reused_tasks (
  batch_id uuid NOT NULL,
  item_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  stage text NOT NULL CHECK(stage IN ('analysis','transcript','storyboard')),
  variant integer NOT NULL,
  revision integer NOT NULL,
  PRIMARY KEY(item_id,stage,variant),
  FOREIGN KEY(item_id,batch_id,workspace_id) REFERENCES fission_batch_items(id,batch_id,workspace_id)
);
