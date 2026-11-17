ALTER TABLE registration_email_verification_codes
  ADD COLUMN invitation_id uuid REFERENCES billing_invitations(id);

CREATE INDEX registration_email_verification_invitation_idx
  ON registration_email_verification_codes(invitation_id)
  WHERE invitation_id IS NOT NULL;

CREATE INDEX registration_email_verification_ip_sent_idx
  ON registration_email_verification_codes(request_ip, sent_at DESC)
  WHERE request_ip IS NOT NULL;
