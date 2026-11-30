SET search_path TO commerce, public;

-- Optional observation only; do not reinterpret historic reviews or backfill token counts.
ALTER TABLE generation_output_reviews ADD COLUMN provider_usage jsonb
  CHECK(provider_usage IS NULL OR (jsonb_typeof(provider_usage)='object' AND provider_usage->>'kind'='provider-reported-tokens-only'));
