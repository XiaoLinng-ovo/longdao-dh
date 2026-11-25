ALTER TABLE users ADD COLUMN phone text CHECK (phone IS NULL OR length(phone) <= 40);

ALTER TABLE registration_email_verification_codes
  DROP CONSTRAINT registration_email_verification_codes_purpose_check,
  ADD CONSTRAINT registration_email_verification_codes_purpose_check
    CHECK (purpose IN ('registration', 'email_change', 'password_change', 'password_reset')),
  ADD COLUMN subject_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN source_email text;

CREATE INDEX account_email_verification_subject_idx
  ON registration_email_verification_codes(subject_user_id, purpose, sent_at DESC);
