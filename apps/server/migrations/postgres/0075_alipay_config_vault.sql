SET search_path TO commerce, public;

CREATE TABLE billing_alipay_configs (
  id uuid PRIMARY KEY,
  version text NOT NULL UNIQUE CHECK (version ~ '^secure-[a-f0-9-]{36}$'),
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_alipay_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  active_version text REFERENCES billing_alipay_configs(version),
  enabled boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR active_version IS NOT NULL)
);
CREATE TABLE billing_alipay_auth_guards (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  failures integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION protect_alipay_config_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ALIPAY_CONFIG_IMMUTABLE';
END;
$$;
CREATE TRIGGER immutable_alipay_config BEFORE UPDATE OR DELETE ON billing_alipay_configs
  FOR EACH ROW EXECUTE FUNCTION protect_alipay_config_version();
