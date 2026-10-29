SET search_path TO commerce, public;

CREATE TABLE fission_transcript_edit_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  review_id uuid NOT NULL UNIQUE REFERENCES fission_transcript_reviews(id) ON DELETE CASCADE,
  before_transcript jsonb NOT NULL,
  asr_transcript jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE fission_transcript_correction_memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  review_id uuid NOT NULL REFERENCES fission_transcript_reviews(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  original text NOT NULL CHECK (char_length(original) BETWEEN 2 AND 40),
  corrected text NOT NULL CHECK (char_length(corrected) BETWEEN 2 AND 40 AND corrected<>original),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (review_id,original,corrected)
);
CREATE INDEX fission_transcript_correction_memory_scope
  ON fission_transcript_correction_memory(workspace_id,product_id,original);
