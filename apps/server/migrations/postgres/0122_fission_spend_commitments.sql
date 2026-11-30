SET search_path TO commerce, public;

-- Authorization accounting, independent of platform credits and supplier invoices.
CREATE TABLE fission_spend_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$' AND length(currency)=3),
  limit_amount numeric(30,12) NOT NULL CHECK(limit_amount>=0),
  accept_reservations boolean NOT NULL DEFAULT false,
  valid_until timestamptz NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  authorization_ref_sha256 text NOT NULL CHECK(authorization_ref_sha256 ~ '^[a-f0-9]{64}$'),
  UNIQUE(organization_id,currency)
);
CREATE TABLE fission_spend_budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  account_id uuid NOT NULL REFERENCES fission_spend_accounts(id),
  root_task_id uuid NOT NULL,
  limit_amount numeric(30,12) NOT NULL CHECK(limit_amount>=0),
  authorization_ref_sha256 text NOT NULL CHECK(authorization_ref_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,root_task_id) REFERENCES generation_tasks(workspace_id,id),
  UNIQUE(workspace_id,id), UNIQUE(root_task_id)
);
CREATE TABLE fission_spend_task_links (
  workspace_id uuid NOT NULL,
  task_id uuid PRIMARY KEY,
  budget_id uuid NOT NULL,
  FOREIGN KEY(workspace_id,task_id) REFERENCES generation_tasks(workspace_id,id),
  FOREIGN KEY(workspace_id,budget_id) REFERENCES fission_spend_budgets(workspace_id,id)
);
CREATE TABLE fission_spend_commitments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  budget_id uuid NOT NULL REFERENCES fission_spend_budgets(id),
  account_id uuid NOT NULL REFERENCES fission_spend_accounts(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  task_id uuid NOT NULL REFERENCES generation_tasks(id),
  request_key uuid NOT NULL,
  stage text NOT NULL CHECK(stage IN ('reference-asr','reference-ocr','reference-review','reference-visual','reference-narrative','concept','script','audit','video','speech','output-review')),
  binding text NOT NULL CHECK(binding ~ '^[a-f0-9]{64}$'),
  cost_basis_sha256 text NOT NULL CHECK(cost_basis_sha256 ~ '^[a-f0-9]{64}$'),
  supplier_account_sha256 text NOT NULL CHECK(supplier_account_sha256 ~ '^[a-f0-9]{64}$'),
  provider_request_id text CHECK(length(provider_request_id) BETWEEN 6 AND 128 AND provider_request_id ~ '^[a-zA-Z0-9_:-]+$' AND provider_request_id !~* '^sk[-_]'),
  reserved_amount numeric(30,12) NOT NULL CHECK(reserved_amount>=0),
  settled_amount numeric(30,12) CHECK(settled_amount>=0),
  status text NOT NULL DEFAULT 'held' CHECK(status IN ('held','dispatching','unknown-execution','settled','released')),
  owner_token uuid NOT NULL,
  settlement_fingerprint text CHECK(settlement_fingerprint ~ '^[a-f0-9]{64}$'),
  ceiling_breached boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK((status='settled')=(settled_amount IS NOT NULL)),
  CHECK((status IN ('settled','released'))=(settlement_fingerprint IS NOT NULL)),
  CHECK(ceiling_breached=(status='settled' AND settled_amount>reserved_amount)),
  UNIQUE(budget_id,request_key)
);
CREATE UNIQUE INDEX fission_spend_provider_identity ON fission_spend_commitments(organization_id,supplier_account_sha256,provider_request_id) WHERE provider_request_id IS NOT NULL;
CREATE INDEX fission_spend_commitments_budget ON fission_spend_commitments(budget_id,status);
CREATE INDEX fission_spend_budgets_account ON fission_spend_budgets(account_id);
CREATE TABLE fission_spend_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  commitment_id uuid NOT NULL REFERENCES fission_spend_commitments(id),
  event_type text NOT NULL CHECK(event_type IN ('reserved','owner-replaced','dispatching','request-identified','unknown-execution','settled','released')),
  evidence_sha256 text CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION immutable_fission_spend_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Fission spend history is append only';
END $$;
CREATE TRIGGER fission_spend_events_immutable BEFORE UPDATE OR DELETE ON fission_spend_events
  FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_history();
CREATE TRIGGER fission_spend_budgets_immutable BEFORE UPDATE OR DELETE ON fission_spend_budgets
  FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_history();
CREATE TRIGGER fission_spend_links_immutable BEFORE UPDATE OR DELETE ON fission_spend_task_links
  FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_history();

CREATE FUNCTION enforce_fission_spend_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='fission_spend_budgets' THEN
    IF NOT EXISTS(SELECT 1 FROM workspaces w JOIN fission_spend_accounts a ON a.organization_id=w.organization_id WHERE w.id=NEW.workspace_id AND a.id=NEW.account_id)
      THEN RAISE EXCEPTION 'FISSION_SPEND_ACCOUNT_SCOPE_CHANGED' USING ERRCODE='23503'; END IF;
  ELSIF NOT EXISTS(SELECT 1 FROM fission_spend_task_links l JOIN fission_spend_budgets b ON b.id=l.budget_id JOIN fission_spend_accounts a ON a.id=b.account_id WHERE l.task_id=NEW.task_id AND l.budget_id=NEW.budget_id AND a.id=NEW.account_id AND a.organization_id=NEW.organization_id)
    THEN RAISE EXCEPTION 'FISSION_SPEND_TASK_SCOPE_CHANGED' USING ERRCODE='23503';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fission_spend_budget_scope BEFORE INSERT ON fission_spend_budgets
  FOR EACH ROW EXECUTE FUNCTION enforce_fission_spend_scope();
CREATE TRIGGER fission_spend_commitment_scope BEFORE INSERT OR UPDATE ON fission_spend_commitments
  FOR EACH ROW EXECUTE FUNCTION enforce_fission_spend_scope();

CREATE FUNCTION immutable_fission_spend_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='fission_spend_accounts' THEN
    IF ROW(OLD.id,OLD.organization_id,OLD.currency) IS DISTINCT FROM ROW(NEW.id,NEW.organization_id,NEW.currency)
      THEN RAISE EXCEPTION 'Fission spend account identity is immutable'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(OLD.id,OLD.budget_id,OLD.account_id,OLD.organization_id,OLD.task_id,OLD.request_key,OLD.stage,OLD.binding,OLD.cost_basis_sha256,OLD.supplier_account_sha256,OLD.reserved_amount,OLD.created_at)
    IS DISTINCT FROM ROW(NEW.id,NEW.budget_id,NEW.account_id,NEW.organization_id,NEW.task_id,NEW.request_key,NEW.stage,NEW.binding,NEW.cost_basis_sha256,NEW.supplier_account_sha256,NEW.reserved_amount,NEW.created_at)
    OR (OLD.provider_request_id IS NOT NULL AND OLD.provider_request_id IS DISTINCT FROM NEW.provider_request_id)
    OR (OLD.status<>'held' AND OLD.owner_token<>NEW.owner_token)
    OR (OLD.status IN ('settled','released') AND OLD IS DISTINCT FROM NEW)
    OR NOT (NEW.status=OLD.status OR (OLD.status='held' AND NEW.status IN ('dispatching','released')) OR (OLD.status='dispatching' AND NEW.status IN ('unknown-execution','settled')) OR (OLD.status='unknown-execution' AND NEW.status='settled'))
    THEN RAISE EXCEPTION 'Fission spend commitment identity or transition is invalid'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fission_spend_account_identity BEFORE UPDATE ON fission_spend_accounts
  FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_identity();
CREATE TRIGGER fission_spend_commitment_identity BEFORE UPDATE ON fission_spend_commitments
  FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_identity();
CREATE TRIGGER fission_spend_commitments_no_delete BEFORE DELETE ON fission_spend_commitments
  FOR EACH ROW EXECUTE FUNCTION immutable_fission_spend_history();
