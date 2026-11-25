CREATE TABLE resource_object_checks (
  asset_id uuid PRIMARY KEY REFERENCES assets(id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  bucket text NOT NULL,
  object_key text NOT NULL,
  expected_bytes bigint NOT NULL,
  observed_bytes bigint,
  status text NOT NULL CHECK(status IN ('present','missing','access-denied','unreachable','size-mismatch')),
  checked_at timestamptz NOT NULL,
  checked_by uuid REFERENCES users(id)
);
CREATE INDEX resource_object_checks_workspace ON resource_object_checks(workspace_id,status,asset_id);
