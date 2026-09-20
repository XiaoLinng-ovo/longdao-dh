SET search_path TO commerce, public;

-- 生成任务超时/自动重试需要系统级事件记录，不能强制要求人工 actor。
ALTER TABLE generation_task_events ALTER COLUMN actor_user_id DROP NOT NULL;
ALTER TABLE generation_task_events ADD COLUMN IF NOT EXISTS actor_type text NOT NULL DEFAULT 'user';
ALTER TABLE generation_task_events DROP CONSTRAINT IF EXISTS generation_task_events_actor_type_check;
ALTER TABLE generation_task_events ADD CONSTRAINT generation_task_events_actor_type_check
  CHECK (actor_type IN ('user','system','platform'));
ALTER TABLE generation_task_events ADD COLUMN IF NOT EXISTS details jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE generation_task_events DROP CONSTRAINT IF EXISTS generation_task_events_action_check;
ALTER TABLE generation_task_events ADD CONSTRAINT generation_task_events_action_check
  CHECK (action IN ('created','started','completed','failed','cancelled','retried','version.created','timed_out'));

-- 记录本次运行开始时间与最近一次超时时间。
-- 超时判定必须以 started_at 为基准，不能用 updated_at：
-- Worker 心跳会刷新 updated_at，否则长耗时任务永远不会被判超时。
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE generation_tasks ADD COLUMN IF NOT EXISTS last_timeout_at timestamptz;

CREATE INDEX IF NOT EXISTS generation_tasks_running_started_idx
  ON generation_tasks (started_at)
  WHERE status = 'running';
