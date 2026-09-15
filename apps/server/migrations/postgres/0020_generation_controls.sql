SET search_path TO commerce, public;

-- Per-task timeout and retry caps required by the generation lifecycle.
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS timeout_seconds integer NOT NULL DEFAULT 1800
  CHECK (timeout_seconds > 0 AND timeout_seconds <= 86400);
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS max_retries integer NOT NULL DEFAULT 3
  CHECK (max_retries >= 0 AND max_retries <= 20);
