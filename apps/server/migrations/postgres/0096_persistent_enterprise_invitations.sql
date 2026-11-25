SET search_path TO commerce, public;

ALTER TABLE enterprise_invitations ALTER COLUMN email DROP NOT NULL;
ALTER TABLE enterprise_invitations ALTER COLUMN expires_at SET DEFAULT (now() + interval '72 hours');
ALTER TABLE enterprise_invitations ADD COLUMN token_secret jsonb;
ALTER TABLE enterprise_invitations ADD COLUMN accepted_by uuid REFERENCES users(id);
