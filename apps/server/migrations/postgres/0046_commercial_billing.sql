CREATE TABLE platform_billing_operators (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billing_plans (
  code text PRIMARY KEY,
  name text NOT NULL,
  concurrency_limit integer NOT NULL CHECK (concurrency_limit BETWEEN 1 AND 100),
  task_types text[] NOT NULL
);
INSERT INTO billing_plans VALUES
 ('trial','体验版',1,ARRAY['frame-analysis','storyboard','product-video','batch-fission']),
 ('standard','标准版',2,ARRAY['frame-analysis','storyboard','product-video','batch-fission']),
 ('team','团队版',5,ARRAY['frame-analysis','storyboard','product-video','batch-fission']);

CREATE TABLE billing_accounts (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  owner_user_id uuid NOT NULL REFERENCES users(id),
  plan_code text NOT NULL REFERENCES billing_plans(code),
  subscription_until timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billing_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  price_fen integer NOT NULL CHECK (price_fen BETWEEN 1 AND 100000000),
  credits integer NOT NULL CHECK (credits BETWEEN 1 AND 100000000),
  plan_code text REFERENCES billing_plans(code),
  duration_days integer NOT NULL DEFAULT 0 CHECK (duration_days BETWEEN 0 AND 366),
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((plan_code IS NULL AND duration_days=0) OR (plan_code IS NOT NULL AND duration_days>0))
);
-- No sale prices are seeded: an operator must publish cost-validated products.
CREATE TABLE billing_rates (
  service text PRIMARY KEY,
  name text NOT NULL,
  credits integer NOT NULL CHECK (credits BETWEEN 1 AND 100000),
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO billing_rates(service,name,credits) VALUES
 ('frame-analysis','视频分析（每次）',10),
 ('storyboard','文案分镜（每次）',10),
 ('video-remix','素材成片（每条）',30),
 ('video-original','AI 原创成片（每条，每 5 秒）',50);

CREATE TABLE billing_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES billing_accounts(organization_id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  created_by uuid NOT NULL REFERENCES users(id),
  product_id uuid NOT NULL REFERENCES billing_products(id),
  snapshot jsonb NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  payment_reference text UNIQUE,
  review_note text,
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(organization_id,idempotency_key)
);

CREATE TABLE billing_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES billing_accounts(organization_id),
  kind text NOT NULL CHECK (kind IN ('paid','gift')),
  available integer NOT NULL CHECK (available>=0),
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved>=0),
  consumed integer NOT NULL DEFAULT 0 CHECK (consumed>=0),
  total integer NOT NULL CHECK (total>0),
  source_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(organization_id,source_key),
  CHECK (available+reserved+consumed=total)
);

CREATE TABLE billing_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES billing_accounts(organization_id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id),
  specification jsonb NOT NULL,
  fingerprint text NOT NULL,
  service text NOT NULL,
  rate_version integer NOT NULL,
  unit_credits integer NOT NULL CHECK (unit_credits>0),
  units integer NOT NULL CHECK (units>0),
  max_credits integer NOT NULL CHECK (max_credits>0),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billing_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES billing_accounts(organization_id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id),
  task_id uuid NOT NULL UNIQUE REFERENCES generation_tasks(id),
  quote_id uuid NOT NULL UNIQUE REFERENCES billing_quotes(id),
  max_credits integer NOT NULL CHECK (max_credits>0),
  settled_credits integer NOT NULL DEFAULT 0 CHECK (settled_credits>=0 AND settled_credits<=max_credits),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','pending','settled','released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
CREATE TABLE billing_allocations (
  reservation_id uuid NOT NULL REFERENCES billing_reservations(id),
  grant_id uuid NOT NULL REFERENCES billing_grants(id),
  credits integer NOT NULL CHECK (credits>0),
  PRIMARY KEY(reservation_id,grant_id)
);
CREATE TABLE billing_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES billing_accounts(organization_id),
  workspace_id uuid REFERENCES workspaces(id),
  actor_id uuid REFERENCES users(id),
  task_id uuid REFERENCES generation_tasks(id),
  entry_type text NOT NULL CHECK (entry_type IN ('paid','gift','reserve','settle','release','pending')),
  available_delta integer NOT NULL DEFAULT 0,
  reserved_delta integer NOT NULL DEFAULT 0,
  consumed_delta integer NOT NULL DEFAULT 0,
  reference_key text NOT NULL,
  note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(organization_id,reference_key)
);
CREATE INDEX billing_ledger_org_created ON billing_ledger(organization_id,created_at DESC,id DESC);
CREATE INDEX billing_reservations_org_status ON billing_reservations(organization_id,status);
CREATE INDEX billing_orders_status_created ON billing_orders(status,created_at DESC);

CREATE FUNCTION billing_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Billing ledger is append only';
END $$;
CREATE TRIGGER billing_ledger_no_changes BEFORE UPDATE OR DELETE ON billing_ledger
FOR EACH ROW EXECUTE FUNCTION billing_ledger_immutable();

-- Task row -> reservation -> account -> grants is the settlement lock order.
CREATE FUNCTION billing_finish_reservation(p_task uuid,p_charge integer,p_note text,p_actor uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE r billing_reservations%ROWTYPE; a record; remaining integer; charged integer;
BEGIN
  SELECT * INTO r FROM billing_reservations WHERE task_id=p_task FOR UPDATE;
  IF NOT FOUND OR r.status IN ('settled','released') THEN RETURN; END IF;
  IF p_charge<0 OR p_charge>r.max_credits THEN RAISE EXCEPTION 'Invalid settlement'; END IF;
  PERFORM 1 FROM billing_accounts WHERE organization_id=r.organization_id FOR UPDATE;
  remaining := p_charge;
  FOR a IN SELECT ba.*,g.kind FROM billing_allocations ba JOIN billing_grants g ON g.id=ba.grant_id
    WHERE ba.reservation_id=r.id ORDER BY (g.kind='gift') DESC,g.created_at,g.id
  LOOP
    charged := LEAST(remaining,a.credits);
    UPDATE billing_grants SET reserved=reserved-a.credits,consumed=consumed+charged,
      available=available+a.credits-charged WHERE id=a.grant_id;
    remaining := remaining-charged;
  END LOOP;
  UPDATE billing_reservations SET status=CASE WHEN p_charge>0 THEN 'settled' ELSE 'released' END,
    settled_credits=p_charge,settled_at=now() WHERE id=r.id;
  INSERT INTO billing_ledger(organization_id,workspace_id,actor_id,task_id,entry_type,
    available_delta,reserved_delta,consumed_delta,reference_key,note)
  VALUES(r.organization_id,r.workspace_id,p_actor,p_task,CASE WHEN p_charge>0 THEN 'settle' ELSE 'release' END,
    r.max_credits-p_charge,-r.max_credits,p_charge,'finish:'||r.id,p_note);
END $$;

CREATE FUNCTION billing_task_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r billing_reservations%ROWTYPE; delivered integer; amount integer; q billing_quotes%ROWTYPE;
BEGIN
  IF NEW.status=OLD.status THEN RETURN NEW; END IF;
  SELECT * INTO r FROM billing_reservations WHERE task_id=NEW.id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.status='queued' AND r.status<>'reserved' THEN
    RAISE EXCEPTION 'Billed task needs a new quote; create a new task';
  END IF;
  IF r.status IN ('settled','released') THEN RETURN NEW; END IF;
  IF NEW.status='succeeded' THEN
    SELECT * INTO q FROM billing_quotes WHERE id=r.quote_id;
    IF NEW.task_type IN ('frame-analysis','storyboard') THEN
      SELECT count(*) INTO delivered FROM generation_versions WHERE task_id=NEW.id
        AND origin<>'manual-edit' AND parameters->'aiStructuredOutput' IS NOT NULL;
      delivered := LEAST(delivered,1);
    ELSE
      SELECT count(DISTINCT asset.id) INTO delivered FROM generation_versions v
        CROSS JOIN LATERAL unnest(v.output_asset_ids) AS output(id)
        JOIN assets asset ON asset.id=output.id AND asset.workspace_id=NEW.workspace_id
        WHERE v.task_id=NEW.id AND v.origin<>'manual-edit' AND asset.status='ready' AND asset.deleted_at IS NULL;
    END IF;
    IF delivered=0 THEN
      UPDATE billing_reservations SET status='pending' WHERE id=r.id;
      INSERT INTO billing_ledger(organization_id,workspace_id,task_id,entry_type,reference_key,note)
        VALUES(r.organization_id,r.workspace_id,NEW.id,'pending','pending:'||r.id,'成功状态缺少可核验产物，待核对') ON CONFLICT DO NOTHING;
    ELSE
      amount := LEAST(r.max_credits,delivered*q.unit_credits);
      PERFORM billing_finish_reservation(NEW.id,amount,'按已持久化产物结算');
    END IF;
  ELSIF NEW.status IN ('failed','cancelled') THEN
    IF NEW.error_code ~ '(TIMEOUT|UNKNOWN)' OR NEW.error_code IN ('GENERATION_OUTPUT_PERSIST_FAILED','AI_PROVIDER_UNAVAILABLE') THEN
      UPDATE billing_reservations SET status='pending' WHERE id=r.id;
      INSERT INTO billing_ledger(organization_id,workspace_id,task_id,entry_type,reference_key,note)
        VALUES(r.organization_id,r.workspace_id,NEW.id,'pending','pending:'||r.id,'结果未知，保留预占等待核对') ON CONFLICT DO NOTHING;
    ELSE
      PERFORM billing_finish_reservation(NEW.id,0,'任务失败或排队取消，释放预占');
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billing_generation_transition AFTER UPDATE OF status ON generation_tasks
FOR EACH ROW EXECUTE FUNCTION billing_task_transition();
