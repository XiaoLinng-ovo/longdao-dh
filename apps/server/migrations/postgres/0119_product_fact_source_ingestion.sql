SET search_path TO commerce, public;

ALTER TABLE product_fact_records ADD CONSTRAINT product_fact_records_scope_id UNIQUE(workspace_id,product_id,id);

CREATE TABLE product_fact_source_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  product_id uuid NOT NULL,
  source_kind text NOT NULL CHECK(source_kind IN ('catalog','authorized-document','first-party')),
  source_ref text NOT NULL CHECK(length(source_ref) BETWEEN 1 AND 180),
  allowed_sku_keys text[] NOT NULL CHECK(cardinality(allowed_sku_keys) BETWEEN 1 AND 100),
  allowed_attributes text[] NOT NULL CHECK(cardinality(allowed_attributes) BETWEEN 1 AND 100),
  expires_at timestamptz NOT NULL,
  status text NOT NULL CHECK(status IN ('active','revoked')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  sequence integer NOT NULL DEFAULT 0 CHECK(sequence>=0),
  updated_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,product_id,id),
  FOREIGN KEY(workspace_id,product_id) REFERENCES products(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE product_fact_source_items (
  workspace_id uuid NOT NULL,
  product_id uuid NOT NULL,
  source_id uuid NOT NULL,
  fact_key text NOT NULL CHECK(length(fact_key) BETWEEN 1 AND 120),
  fact_id uuid NOT NULL UNIQUE,
  fact_revision integer NOT NULL CHECK(fact_revision>0),
  PRIMARY KEY(source_id,fact_key),
  FOREIGN KEY(workspace_id,product_id,source_id) REFERENCES product_fact_source_grants(workspace_id,product_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,product_id,fact_id) REFERENCES product_fact_records(workspace_id,product_id,id) ON DELETE CASCADE
);
CREATE TABLE product_fact_source_ingestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  product_id uuid NOT NULL,
  source_id uuid NOT NULL,
  request_key uuid NOT NULL,
  payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[a-f0-9]{64}$'),
  declared_document_sha256 text NOT NULL CHECK(declared_document_sha256 ~ '^[a-f0-9]{64}$'),
  document_ref text NOT NULL,
  source_revision integer NOT NULL,
  authorization_snapshot jsonb NOT NULL,
  submitted_payload jsonb NOT NULL,
  payload jsonb NOT NULL,
  sequence integer NOT NULL CHECK(sequence>0),
  result jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_id,request_key),
  UNIQUE(source_id,sequence),
  FOREIGN KEY(workspace_id,product_id,source_id) REFERENCES product_fact_source_grants(workspace_id,product_id,id) ON DELETE CASCADE
);
