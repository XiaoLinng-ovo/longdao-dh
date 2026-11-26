CREATE TABLE platform_smtp_diagnostics (
  kind text PRIMARY KEY CHECK (kind IN ('connection','test_email')),
  configuration_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('passed','failed')),
  checked_at timestamptz NOT NULL,
  error_code text CHECK (error_code IN ('SMTP_VERIFY_FAILED','SMTP_TEST_FAILED'))
);
