CREATE TABLE account_closure_ledger_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  ledger_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence >= 0),
  head text NOT NULL CHECK (head ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A restore must not automatically submit old queued/running work to paid providers.
-- Keep original tasks, billing records and provider checkpoints intact for manual review.
CREATE TABLE account_restore_quarantined_tasks (
  task_id uuid PRIMARY KEY REFERENCES generation_tasks(id),
  quarantined_at timestamptz NOT NULL DEFAULT now()
);
