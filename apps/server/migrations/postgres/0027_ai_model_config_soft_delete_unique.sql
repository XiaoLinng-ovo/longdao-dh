SET search_path TO commerce, public;

-- 模型配置采用软删除；唯一性只约束未删除行，避免删除后无法重建同名配置。
ALTER TABLE ai_model_configs DROP CONSTRAINT IF EXISTS ai_model_configs_workspace_id_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS ai_model_configs_workspace_name_active_key
  ON ai_model_configs (workspace_id, name) WHERE deleted_at IS NULL;
