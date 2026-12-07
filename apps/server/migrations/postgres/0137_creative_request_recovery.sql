SET search_path TO commerce, public;
CREATE TABLE generation_creative_recoveries (
  request_id uuid PRIMARY KEY REFERENCES generation_creative_requests(id) ON DELETE CASCADE,
  acknowledged_by uuid NOT NULL REFERENCES users(id),
  acknowledged_at timestamptz NOT NULL DEFAULT now()
);
