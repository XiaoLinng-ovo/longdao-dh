SET search_path TO commerce, public;

CREATE TABLE fission_speech_spend_authorizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 budget_id uuid NOT NULL REFERENCES fission_spend_budgets(id),
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 stage text NOT NULL CHECK(stage IN ('reference-asr','reference-ocr')),
 request_model text NOT NULL CHECK(length(request_model) BETWEEN 1 AND 160),
 secondary_revision text CHECK(secondary_revision ~ '^[a-f0-9]{64}$'),
 source_binding_sha256 text NOT NULL CHECK(source_binding_sha256 ~ '^[a-f0-9]{64}$'),
 max_request_units integer NOT NULL CHECK(max_request_units BETWEEN 1 AND 600),
 max_request_amount numeric(30,12) NOT NULL CHECK(max_request_amount>=0),
 cost_basis_sha256 text NOT NULL CHECK(cost_basis_sha256 ~ '^[a-f0-9]{64}$'),
 supplier_account_sha256 text NOT NULL CHECK(supplier_account_sha256 ~ '^[a-f0-9]{64}$'),
 valid_until timestamptz NOT NULL,
 authorized_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(budget_id,stage,request_model),
 CHECK(stage<>'reference-ocr' OR (request_model='gateway-subtitle-ocr' AND secondary_revision IS NULL))
);
CREATE FUNCTION validate_fission_speech_spend_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM fission_spend_budgets b JOIN fission_spend_accounts a ON a.id=b.account_id
   JOIN workspaces w ON w.id=NEW.workspace_id AND w.organization_id=a.organization_id
   WHERE b.id=NEW.budget_id AND b.workspace_id=w.id) THEN
  RAISE EXCEPTION 'FISSION_SPEECH_SPEND_SCOPE_INVALID' USING ERRCODE='23503';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fission_speech_spend_scope BEFORE INSERT ON fission_speech_spend_authorizations
 FOR EACH ROW EXECUTE FUNCTION validate_fission_speech_spend_scope();
CREATE TRIGGER fission_speech_spend_immutable BEFORE UPDATE OR DELETE ON fission_speech_spend_authorizations
 FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_history();
