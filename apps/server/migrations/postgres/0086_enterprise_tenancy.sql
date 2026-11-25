SET search_path TO commerce, public;

ALTER TABLE organizations ADD COLUMN status text NOT NULL DEFAULT 'active'
  CHECK (status IN ('active','suspended'));
ALTER TABLE organizations ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE memberships ADD COLUMN status text NOT NULL DEFAULT 'active'
  CHECK (status IN ('active','disabled','removed'));
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check
  CHECK (role IN ('brand_operator','reviewer','agency_operator','platform_admin','tenant_admin'));

-- Platform authority is no longer granted by changing a workspace membership.
CREATE TABLE platform_administrators (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform_administrators(user_id)
  SELECT DISTINCT user_id FROM memberships WHERE role='platform_admin';

-- Only an explicitly recorded billing owner is promoted. Unknown owners require
-- platform appointment rather than granting authority to the first employee.
UPDATE memberships m SET role='tenant_admin'
FROM workspaces w JOIN billing_accounts b ON b.organization_id=w.organization_id
WHERE m.workspace_id=w.id AND m.user_id=b.owner_user_id AND m.role<>'platform_admin';

CREATE TABLE enterprise_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('tenant_admin','brand_operator')),
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '48 hours',
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX enterprise_invitations_scope ON enterprise_invitations(workspace_id,lower(email));

CREATE TABLE enterprise_ai_settings (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  secret jsonb,
  key_suffix text NOT NULL DEFAULT '',
  bindings jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE enterprise_model_catalog (
  model text PRIMARY KEY,
  capabilities text[] NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (capabilities <@ ARRAY['storyboard','video_analysis','video_generation',
    'transcript_proofread','reference_image_chat','reference_image_edit']::text[])
);

-- Unknown upstream costs are never silently carried over to BYOK tenants.
ALTER TABLE organizations ADD COLUMN ai_billing_mode text NOT NULL DEFAULT 'byok'
  CHECK (ai_billing_mode='byok');
ALTER TABLE organizations ADD COLUMN byok_pricing_approved boolean NOT NULL DEFAULT false;

CREATE TABLE enterprise_speech_policies (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  enabled boolean NOT NULL DEFAULT true,
  asr_seconds integer NOT NULL DEFAULT 1800 CHECK (asr_seconds>=0),
  ocr_seconds integer NOT NULL DEFAULT 1800 CHECK (ocr_seconds>=0),
  tts_characters integer NOT NULL DEFAULT 10000 CHECK (tts_characters>=0),
  last_served_at timestamptz NOT NULL DEFAULT 'epoch'
);
CREATE TABLE enterprise_speech_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  operation text NOT NULL CHECK (operation IN ('asr','ocr','tts')),
  units integer NOT NULL CHECK (units>0),
  period date NOT NULL DEFAULT date_trunc('month',now())::date,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed')),
  lease_until timestamptz NOT NULL DEFAULT now()+interval '20 minutes',
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX enterprise_speech_jobs_queue ON enterprise_speech_jobs(status,created_at);
CREATE INDEX enterprise_speech_jobs_usage ON enterprise_speech_jobs(organization_id,period,operation,status);

-- BYOK prices are explicitly configured; legacy bundled AI prices are not copied.
CREATE TABLE byok_service_rates (
  service text PRIMARY KEY CHECK (service IN ('frame-analysis','storyboard','video-original','video-remix')),
  name text NOT NULL,
  credits integer NOT NULL CHECK (credits>0 AND credits<=1000000),
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE billing_quotes ADD COLUMN cost_breakdown jsonb;
