SET search_path TO commerce, public;

CREATE TABLE generation_output_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_id uuid NOT NULL,
  variant_index integer NOT NULL CHECK(variant_index BETWEEN 1 AND 100),
  asset_id uuid NOT NULL,
  published_asset_id uuid,
  source_candidate_id uuid,
  binding text NOT NULL,
  media_sha256 text NOT NULL CHECK(media_sha256 ~ '^[0-9a-f]{64}$'),
  media jsonb NOT NULL,
  screening jsonb,
  decision text NOT NULL DEFAULT 'not-assessed' CHECK(decision IN ('not-assessed','qualified','qualified-with-warnings','insufficient')),
  report jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(task_id,variant_index),
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,source_candidate_id) REFERENCES generation_output_candidates(workspace_id,id) ON DELETE SET NULL (source_candidate_id),
  FOREIGN KEY(workspace_id,published_asset_id) REFERENCES assets(workspace_id,id) ON DELETE SET NULL (published_asset_id)
);

CREATE TABLE generation_output_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  candidate_id uuid NOT NULL,
  group_index integer NOT NULL CHECK(group_index BETWEEN 0 AND 14),
  binding text NOT NULL,
  status text NOT NULL CHECK(status IN ('running','succeeded','failed','unknown-execution')),
  owner_token uuid NOT NULL,
  result jsonb,
  error_code text,
  provider_request_id text,
  source_review_id uuid,
  cost_amount numeric CHECK(cost_amount >= 0),
  cost_currency text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE(candidate_id,group_index),
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,source_review_id) REFERENCES generation_output_reviews(workspace_id,id) ON DELETE SET NULL (source_review_id),
  FOREIGN KEY(workspace_id,candidate_id) REFERENCES generation_output_candidates(workspace_id,id) ON DELETE CASCADE
);

CREATE INDEX generation_output_candidates_scope ON generation_output_candidates(workspace_id,task_id);
CREATE UNIQUE INDEX generation_output_candidates_publication ON generation_output_candidates(published_asset_id) WHERE published_asset_id IS NOT NULL;
