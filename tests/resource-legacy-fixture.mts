import type {PoolClient} from 'pg';

// Legacy rows are fixtures only. Production must never recreate task-only resources.
export async function legacyGenerationPlaceholder(client:PoolClient,workspaceId:string,taskId:string){
  const row=(await client.query(`INSERT INTO resource_items(workspace_id,canonical_key,category,title,generation_task_id)
    SELECT workspace_id,'generation-task:'||id,'ai-video','视频生成任务',id FROM generation_tasks
    WHERE workspace_id=$1 AND id=$2 AND task_type IN ('product-video','batch-fission') RETURNING id`,[workspaceId,taskId])).rows[0];
  if(!row)return undefined;
  await client.query(`INSERT INTO resource_item_sources(workspace_id,user_id,resource_id,source_type,source_id,source_slot,created_at)
    SELECT workspace_id,created_by,$3,'generation',id,'task',created_at FROM generation_tasks WHERE workspace_id=$1 AND id=$2`,[workspaceId,taskId,row.id]);
  return row.id as string;
}
