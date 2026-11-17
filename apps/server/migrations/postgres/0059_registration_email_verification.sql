CREATE TABLE registration_email_verification_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  purpose text NOT NULL DEFAULT 'registration' CHECK (purpose IN ('registration')),
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  request_ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX registration_email_verification_active_idx
  ON registration_email_verification_codes(email, purpose, created_at DESC)
  WHERE consumed_at IS NULL;

CREATE INDEX registration_email_verification_created_idx
  ON registration_email_verification_codes(created_at DESC);
