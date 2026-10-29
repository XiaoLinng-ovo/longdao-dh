SET search_path TO commerce, public;

CREATE TABLE IF NOT EXISTS user_access_policies (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  can_use_platform boolean NOT NULL DEFAULT true,
  can_generate_video boolean NOT NULL DEFAULT true,
  video_generation_limit integer CHECK (video_generation_limit IS NULL OR video_generation_limit >= 0),
  video_generation_used integer NOT NULL DEFAULT 0 CHECK (video_generation_used >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO user_access_policies (user_id)
SELECT id FROM users
ON CONFLICT (user_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS platform_ai_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  base_url text NOT NULL DEFAULT '',
  api_key text,
  model text,
  enabled boolean NOT NULL DEFAULT false,
  updated_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform_ai_config (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;
