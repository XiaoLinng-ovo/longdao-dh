CREATE TABLE platform_ai_capabilities (
  capability text PRIMARY KEY CHECK (capability IN ('storyboard','video_analysis','video_generation','transcription','speech','transcript_proofread')),
  base_url text NOT NULL DEFAULT '',
  api_key text,
  model text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT false,
  voice text NOT NULL DEFAULT 'zf_001',
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
