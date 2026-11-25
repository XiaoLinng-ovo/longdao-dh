ALTER TABLE billing_orders ADD COLUMN payment_channel text NOT NULL DEFAULT 'manual'
  CHECK (payment_channel IN ('manual','alipay'));
ALTER TABLE billing_grants ADD COLUMN refund_held integer NOT NULL DEFAULT 0 CHECK (refund_held>=0);
ALTER TABLE billing_grants ADD COLUMN revoked integer NOT NULL DEFAULT 0 CHECK (revoked>=0);
DO $$ DECLARE constraint_name text; BEGIN
  SELECT conname INTO constraint_name FROM pg_constraint WHERE conrelid='billing_grants'::regclass
    AND contype='c' AND pg_get_constraintdef(oid) LIKE '%available%reserved%consumed%total%';
  IF constraint_name IS NULL THEN RAISE EXCEPTION 'Grant conservation constraint not found'; END IF;
  EXECUTE format('ALTER TABLE billing_grants DROP CONSTRAINT %I',constraint_name);
END $$;
ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_conservation
  CHECK (available+reserved+consumed+refund_held+revoked=total);
ALTER TABLE billing_ledger DROP CONSTRAINT billing_ledger_entry_type_check;
ALTER TABLE billing_ledger ADD CONSTRAINT billing_ledger_entry_type_check CHECK
  (entry_type IN ('paid','gift','reserve','settle','release','pending','refund_hold','refund_release','refund'));
ALTER TABLE billing_ledger ADD COLUMN refund_held_delta integer NOT NULL DEFAULT 0;
ALTER TABLE billing_ledger ADD COLUMN revoked_delta integer NOT NULL DEFAULT 0;
CREATE TABLE billing_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE REFERENCES billing_orders(id),
  merchant_order_no text NOT NULL UNIQUE,
  config_version text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox','production')),
  app_id text NOT NULL,
  seller_id text NOT NULL,
  amount_fen integer NOT NULL CHECK (amount_fen>0),
  trade_no text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','closed')),
  fulfillment text NOT NULL DEFAULT 'pending' CHECK (fulfillment IN ('pending','delivered','error')),
  paid_at timestamptz,
  provider_paid_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes',
  next_check_at timestamptz NOT NULL DEFAULT now()+interval '30 seconds',
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(environment,trade_no)
);
CREATE INDEX billing_payments_recovery ON billing_payments(next_check_at) WHERE status='pending' OR fulfillment<>'delivered';
CREATE TABLE billing_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES billing_payments(id),
  event_key text NOT NULL UNIQUE,
  source text NOT NULL CHECK (source IN ('notify','query','close')),
  trade_status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL UNIQUE REFERENCES billing_payments(id),
  request_no text NOT NULL UNIQUE,
  amount_fen integer NOT NULL CHECK (amount_fen>0),
  credits integer NOT NULL CHECK (credits>0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','rejected')),
  reason text NOT NULL,
  approved_by uuid NOT NULL REFERENCES users(id),
  next_check_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  provider_refunded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_payment_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid REFERENCES billing_payments(id),
  stage text NOT NULL,
  error_code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  config_version text NOT NULL,
  bill_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('running','completed','error')),
  summary jsonb NOT NULL DEFAULT '{}',
  differences jsonb NOT NULL DEFAULT '[]',
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(config_version,bill_date)
);
