SET search_path TO commerce, public;

-- Explicit immutable reservation declarations, not verified supplier price guarantees.
CREATE TABLE fission_chat_spend_authorizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), budget_id uuid NOT NULL REFERENCES fission_spend_budgets(id),
 workspace_id uuid NOT NULL, stage text NOT NULL CHECK(stage IN ('reference-review','reference-visual','reference-narrative','concept','script','audit','output-review')),
 capability text NOT NULL CHECK(capability IN ('video_analysis','storyboard','transcript_proofread')),
 source_config_id uuid NOT NULL REFERENCES enterprise_ai_configs(id), source_revision integer NOT NULL CHECK(source_revision>0),
 binding_revision integer NOT NULL CHECK(binding_revision>0), enterprise_revision integer NOT NULL CHECK(enterprise_revision>0),
 max_request_amount numeric(30,12) NOT NULL CHECK(max_request_amount>=0),
 cost_basis_sha256 text NOT NULL CHECK(cost_basis_sha256 ~ '^[a-f0-9]{64}$'),
 supplier_account_sha256 text NOT NULL CHECK(supplier_account_sha256 ~ '^[a-f0-9]{64}$'),
 valid_until timestamptz NOT NULL, authorized_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,budget_id) REFERENCES fission_spend_budgets(workspace_id,id),
 UNIQUE(budget_id,stage,capability),
 CHECK((capability='video_analysis' AND stage IN ('reference-visual','reference-narrative','output-review')) OR
       (capability='transcript_proofread' AND stage='reference-review') OR
       (capability='storyboard' AND stage IN ('concept','script','audit')))
);
CREATE TRIGGER fission_chat_spend_authorizations_immutable BEFORE UPDATE OR DELETE ON fission_chat_spend_authorizations
 FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_history();
CREATE FUNCTION validate_fission_chat_spend_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM fission_spend_budgets b JOIN fission_spend_accounts a ON a.id=b.account_id
   JOIN workspaces w ON w.id=b.workspace_id AND w.organization_id=a.organization_id
   JOIN enterprise_ai_configs c ON c.id=NEW.source_config_id AND c.organization_id=a.organization_id
   WHERE b.id=NEW.budget_id AND b.workspace_id=NEW.workspace_id) THEN
  RAISE EXCEPTION 'FISSION_CHAT_SPEND_SOURCE_SCOPE_INVALID' USING ERRCODE='23503';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fission_chat_spend_authorization_scope BEFORE INSERT ON fission_chat_spend_authorizations
 FOR EACH ROW EXECUTE FUNCTION validate_fission_chat_spend_scope();
