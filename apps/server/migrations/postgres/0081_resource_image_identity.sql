CREATE TABLE image_fingerprints (
  workspace_id uuid NOT NULL REFERENCES workspaces(id), asset_id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'), byte_size bigint NOT NULL CHECK(byte_size>0),
  mime_type text NOT NULL CHECK(mime_type IN ('image/png','image/jpeg','image/webp')),
  visual_hash text CHECK(visual_hash ~ '^[0-9a-f]{64}$'), visual_version text,
  verified_at timestamptz NOT NULL DEFAULT now(), object_available boolean NOT NULL DEFAULT true, object_checked_at timestamptz,
  PRIMARY KEY(workspace_id,asset_id), FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id)
);
CREATE INDEX image_fingerprints_content ON image_fingerprints(workspace_id,sha256,byte_size,mime_type);
CREATE TABLE resource_image_groups (
  id uuid NOT NULL, workspace_id uuid NOT NULL REFERENCES workspaces(id), user_id uuid NOT NULL REFERENCES users(id),
  sha256 text NOT NULL, byte_size bigint NOT NULL, mime_type text NOT NULL,
  title_override text, hidden_at timestamptz, revision bigint NOT NULL DEFAULT 0, enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,user_id,sha256,byte_size,mime_type), PRIMARY KEY(workspace_id,user_id,id)
);
CREATE TABLE resource_image_group_members (
  workspace_id uuid NOT NULL, user_id uuid NOT NULL, group_id uuid NOT NULL, resource_id uuid NOT NULL,
  batch_id uuid, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,user_id,resource_id),
  FOREIGN KEY(workspace_id,user_id,group_id) REFERENCES resource_image_groups(workspace_id,user_id,id),
  FOREIGN KEY(workspace_id,resource_id) REFERENCES resource_items(workspace_id,id)
);
CREATE INDEX resource_image_group_members_group ON resource_image_group_members(workspace_id,user_id,group_id);
CREATE TABLE image_upload_attempts (
  workspace_id uuid NOT NULL REFERENCES workspaces(id), user_id uuid NOT NULL REFERENCES users(id), attempt_id uuid NOT NULL,
  sha256 text NOT NULL, byte_size bigint NOT NULL, mime_type text NOT NULL, title text NOT NULL DEFAULT '',
  response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,user_id,attempt_id)
);
CREATE TABLE resource_image_dedup_batches (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), user_id uuid NOT NULL REFERENCES users(id),
  checkpoint uuid, scanned integer NOT NULL DEFAULT 0, grouped integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','complete','rolled-back')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
