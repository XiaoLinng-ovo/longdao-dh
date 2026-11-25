SET search_path TO commerce, public;

-- Preserve historical products, quotes and immutable money records.
UPDATE billing_products SET enabled=false,updated_at=now();
ALTER TABLE billing_products DROP CONSTRAINT billing_products_credits_check;
ALTER TABLE billing_products ADD CONSTRAINT billing_products_credits_check CHECK (credits BETWEEN 0 AND 100000000);
ALTER TABLE billing_quotes DROP CONSTRAINT billing_quotes_unit_credits_check;
ALTER TABLE billing_quotes DROP CONSTRAINT billing_quotes_max_credits_check;
ALTER TABLE billing_quotes ADD CONSTRAINT billing_quotes_unit_credits_check CHECK (unit_credits>=0);
ALTER TABLE billing_quotes ADD CONSTRAINT billing_quotes_max_credits_check CHECK (max_credits>=0);

INSERT INTO billing_plans(code,name,concurrency_limit,task_types) VALUES
 ('all_features','全部功能订阅',5,ARRAY['frame-analysis','storyboard','product-video','batch-fission']);

CREATE TABLE subscription_task_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES billing_accounts(organization_id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id),
  task_id uuid NOT NULL UNIQUE REFERENCES generation_tasks(id),
  quote_id uuid NOT NULL UNIQUE REFERENCES billing_quotes(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_confirmations_org_created ON subscription_task_confirmations(organization_id,created_at DESC);
