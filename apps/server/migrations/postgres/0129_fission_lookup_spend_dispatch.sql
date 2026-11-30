SET search_path TO commerce, public;

ALTER TABLE fission_spend_commitments DROP CONSTRAINT fission_spend_commitments_stage_check;
ALTER TABLE fission_spend_commitments ADD CONSTRAINT fission_spend_commitments_stage_check
 CHECK(stage IN ('reference-asr','reference-ocr','reference-lookup','reference-review','reference-visual','reference-narrative','concept','script','audit','video','speech','output-review'));

CREATE TABLE fission_lookup_spend_authorizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 budget_id uuid NOT NULL UNIQUE REFERENCES fission_spend_budgets(id),
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 source_binding_sha256 text NOT NULL CHECK(source_binding_sha256 ~ '^[a-f0-9]{64}$'),
 max_input_bytes integer NOT NULL CHECK(max_input_bytes BETWEEN 1 AND 131072),
 max_keywords integer NOT NULL CHECK(max_keywords=2),
 max_request_amount numeric(30,12) NOT NULL CHECK(max_request_amount>=0),
 cost_basis_sha256 text NOT NULL CHECK(cost_basis_sha256 ~ '^[a-f0-9]{64}$'),
 supplier_account_sha256 text NOT NULL CHECK(supplier_account_sha256 ~ '^[a-f0-9]{64}$'),
 valid_until timestamptz NOT NULL,
 authorized_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER fission_lookup_spend_scope BEFORE INSERT ON fission_lookup_spend_authorizations
 FOR EACH ROW EXECUTE FUNCTION validate_fission_speech_spend_scope();
CREATE TRIGGER fission_lookup_spend_immutable BEFORE UPDATE OR DELETE ON fission_lookup_spend_authorizations
 FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_history();
