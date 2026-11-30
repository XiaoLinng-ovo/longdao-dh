SET search_path TO commerce, public;

CREATE TABLE reference_name_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES generation_tasks(id) ON DELETE CASCADE,
  catalog_fingerprint text NOT NULL,
  source_fingerprint text NOT NULL,
  original text NOT NULL CHECK(length(original) BETWEEN 2 AND 40),
  corrected text NOT NULL CHECK(length(corrected) BETWEEN 2 AND 40),
  evidence jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '90 days',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,product_id,catalog_fingerprint,source_fingerprint,original,corrected),
  FOREIGN KEY(workspace_id,product_id) REFERENCES products(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX reference_name_observations_lookup ON reference_name_observations(workspace_id,product_id,catalog_fingerprint,expires_at);
