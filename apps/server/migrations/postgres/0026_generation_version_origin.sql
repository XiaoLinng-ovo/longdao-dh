SET search_path TO commerce, public;

-- 生成版本来源：模型生成 vs 人工微调，保证可追溯。
ALTER TABLE generation_versions ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'generated';

ALTER TABLE generation_versions DROP CONSTRAINT IF EXISTS generation_versions_origin_check;
ALTER TABLE generation_versions ADD CONSTRAINT generation_versions_origin_check CHECK (origin IN ('generated', 'manual-edit'));

CREATE INDEX IF NOT EXISTS generation_versions_origin_idx ON generation_versions (task_id, origin, version DESC);

-- 版本创建事件纳入任务事件流。
ALTER TABLE generation_task_events DROP CONSTRAINT IF EXISTS generation_task_events_action_check;
ALTER TABLE generation_task_events ADD CONSTRAINT generation_task_events_action_check CHECK (action IN ('created', 'started', 'completed', 'failed', 'cancelled', 'retried', 'version.created'));
