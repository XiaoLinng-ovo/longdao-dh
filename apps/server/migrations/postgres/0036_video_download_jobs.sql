SET search_path TO commerce, public;
CREATE TABLE video_download_batches (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 created_by uuid NOT NULL REFERENCES users(id), request_key uuid NOT NULL,
 acknowledged_at timestamptz, selection jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id, created_by, request_key)
);
CREATE TABLE video_download_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), batch_id uuid NOT NULL REFERENCES video_download_batches(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id), ordinal integer NOT NULL,
 source_id text NOT NULL, source_url text NOT NULL, source_metadata jsonb NOT NULL,
 product_id uuid NOT NULL REFERENCES products(id), mode text NOT NULL CHECK(mode IN ('direct','browser')),
 status text NOT NULL CHECK(status IN ('queued','awaiting_rpa','downloading','uploading','verifying','succeeded','failed','cancelled')),
 attempts integer NOT NULL DEFAULT 0, lease_token uuid, lease_until timestamptz,
 object_key text, bucket text, result_material_id uuid REFERENCES video_materials(id),
 error_message text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(batch_id, ordinal), UNIQUE(batch_id, source_id)
);
CREATE INDEX video_download_queue ON video_download_jobs(mode,status,created_at);
CREATE INDEX video_download_workspace ON video_download_batches(workspace_id,created_by,created_at DESC);
CREATE TABLE video_download_agents (
 workspace_id uuid PRIMARY KEY REFERENCES workspaces(id), state text NOT NULL,
 detail text NOT NULL, heartbeat_at timestamptz NOT NULL DEFAULT now()
);
