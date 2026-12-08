CREATE TABLE IF NOT EXISTS commerce.runtime_configuration (
  key text PRIMARY KEY CHECK (key ~ '^[A-Z][A-Z0-9_]*$'),
  encrypted_value jsonb NOT NULL CHECK (jsonb_typeof(encrypted_value) = 'object'),
  revision bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS commerce.runtime_configuration_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  initialized_at timestamptz NOT NULL DEFAULT now()
);
