CREATE TABLE video_fingerprints (
  workspace_id uuid NOT NULL REFERENCES workspaces(id), asset_id uuid NOT NULL,
  sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'), byte_size bigint NOT NULL CHECK(byte_size>0),
  bucket text NOT NULL, object_key text NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,asset_id), FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id)
);
CREATE INDEX video_fingerprints_content ON video_fingerprints(workspace_id,sha256,byte_size);
CREATE TABLE resource_video_groups (
  id uuid NOT NULL, workspace_id uuid NOT NULL REFERENCES workspaces(id), user_id uuid NOT NULL REFERENCES users(id),
  category text NOT NULL CHECK(category IN ('video','ai-video')), sha256 text NOT NULL, byte_size bigint NOT NULL,
  title_override text, hidden_at timestamptz, revision bigint NOT NULL DEFAULT 0,
  enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,user_id,id), UNIQUE(workspace_id,user_id,category,sha256,byte_size)
);
CREATE TABLE resource_video_group_members (
  workspace_id uuid NOT NULL, user_id uuid NOT NULL, group_id uuid NOT NULL, resource_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,user_id,resource_id),
  FOREIGN KEY(workspace_id,user_id,group_id) REFERENCES resource_video_groups(workspace_id,user_id,id),
  FOREIGN KEY(workspace_id,resource_id) REFERENCES resource_items(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX resource_video_group_members_group ON resource_video_group_members(workspace_id,user_id,group_id);
