SET search_path TO commerce, public;

CREATE TABLE IF NOT EXISTS platform_smtp_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  host text NOT NULL DEFAULT '',
  port integer NOT NULL DEFAULT 587 CHECK (port BETWEEN 1 AND 65535),
  secure boolean NOT NULL DEFAULT false,
  username text NOT NULL DEFAULT '',
  sender text NOT NULL DEFAULT '',
  reply_to text NOT NULL DEFAULT '',
  password_ciphertext text NOT NULL DEFAULT '',
  password_iv text NOT NULL DEFAULT '',
  password_auth_tag text NOT NULL DEFAULT '',
  password_masked text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
