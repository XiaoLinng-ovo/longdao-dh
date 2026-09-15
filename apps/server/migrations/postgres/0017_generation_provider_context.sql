ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS provider text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS prompt_version text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS provider_request_id text;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS provider_result jsonb;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS cost_amount numeric(14,2);
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS cost_currency text DEFAULT 'CNY';
