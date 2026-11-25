ALTER TABLE platform_ai_capabilities DROP CONSTRAINT platform_ai_capabilities_capability_check;
ALTER TABLE platform_ai_capabilities ADD CONSTRAINT platform_ai_capabilities_capability_check
  CHECK (capability IN ('storyboard','video_analysis','video_generation','transcription','speech','transcript_proofread','reference_image_chat','reference_image_edit'));

CREATE TABLE reference_image_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id),
  messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE reference_image_requests (
  conversation_id uuid NOT NULL REFERENCES reference_image_conversations(id),
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  action text NOT NULL CHECK (action IN ('chat','edit')),
  status text NOT NULL CHECK (status IN ('processing','completed','failed')),
  result jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(conversation_id, request_id)
);
CREATE INDEX reference_image_conversations_owner ON reference_image_conversations(user_id, workspace_id, created_at);
CREATE INDEX reference_image_requests_created ON reference_image_requests(created_at);
