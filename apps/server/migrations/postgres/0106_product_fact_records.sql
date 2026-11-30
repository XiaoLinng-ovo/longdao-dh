SET search_path TO commerce, public;

CREATE TABLE product_fact_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  sku_key text NOT NULL DEFAULT '' CHECK(length(sku_key)<=120),
  attribute text NOT NULL CHECK(length(attribute) BETWEEN 1 AND 100),
  value text NOT NULL CHECK(length(value) BETWEEN 1 AND 400),
  unit text NOT NULL DEFAULT '' CHECK(length(unit)<=40),
  fact_text text NOT NULL CHECK(length(fact_text) BETWEEN 1 AND 400),
  source_kind text NOT NULL CHECK(source_kind IN ('catalog','authorized-document','first-party','operator-confirmed')),
  source_ref text NOT NULL CHECK(length(source_ref) BETWEEN 1 AND 500),
  observed_at timestamptz NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz,
  dynamic boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','verified','conflict','revoked')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,product_id) REFERENCES products(workspace_id,id) ON DELETE CASCADE,
  CHECK(valid_until IS NULL OR valid_until>valid_from),
  CHECK(NOT dynamic OR valid_until IS NOT NULL)
);
CREATE INDEX product_fact_records_lookup ON product_fact_records(workspace_id,product_id,sku_key,status);
