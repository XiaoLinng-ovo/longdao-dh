SET search_path TO commerce, public;
CREATE INDEX resource_items_generation ON resource_items(workspace_id,generation_task_id) WHERE generation_task_id IS NOT NULL;
CREATE INDEX resource_sources_generation ON resource_item_sources(workspace_id,user_id,source_id) WHERE source_type='generation' AND revoked_at IS NULL;
CREATE INDEX resource_hidden_personal ON resource_user_state(workspace_id,user_id,resource_id) WHERE hidden_at IS NOT NULL;
CREATE INDEX assets_resource_cover ON assets(workspace_id,source_asset_id,created_at DESC,id DESC)
  WHERE asset_type='thumbnail' AND status='ready' AND deleted_at IS NULL AND byte_size>0;
