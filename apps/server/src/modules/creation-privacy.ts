import type { FastifyRequest } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser } from '../infrastructure/http.js';
import { resourceRetentionDays } from './resource-retention.js';

function assetTaskRelation(alias: string) {
  return `t.workspace_id=${alias}.workspace_id AND (
    t.output_asset_id IN (${alias}.id,${alias}.source_asset_id)
    OR ${alias}.metadata->>'taskId'=t.id::text
    OR EXISTS(SELECT 1 FROM generation_versions v WHERE v.task_id=t.id AND v.workspace_id=t.workspace_id
      AND (${alias}.id=ANY(v.output_asset_ids) OR ${alias}.source_asset_id=ANY(v.output_asset_ids)))
    OR EXISTS(SELECT 1 FROM fission_original_shots s WHERE s.task_id=t.id AND s.workspace_id=t.workspace_id
      AND s.asset_id IN (${alias}.id,${alias}.source_asset_id)))`;
}

// Only final, archived videos are enterprise-shared. Checkpoints and analysis frames stay private.
export const sharedGenerationSource = `s.source_type='generation' AND s.revoked_at IS NULL
  AND (SELECT min(first.created_at) FROM resource_item_sources first WHERE first.workspace_id=s.workspace_id
    AND first.resource_id=s.resource_id AND first.user_id=s.user_id)+interval '${resourceRetentionDays} days'>now()
  AND EXISTS(SELECT 1 FROM resource_items ri JOIN generation_tasks gt
    ON gt.id=s.source_id AND gt.workspace_id=s.workspace_id AND gt.created_by=s.user_id
    JOIN assets final ON final.id=ri.asset_id AND final.workspace_id=ri.workspace_id
    WHERE ri.id=s.resource_id AND ri.workspace_id=s.workspace_id AND ri.category='ai-video'
      AND gt.task_type IN ('product-video','batch-fission')
      AND final.asset_type='video' AND final.status='ready' AND final.deleted_at IS NULL AND final.byte_size>0
      AND (gt.output_asset_id=final.id OR EXISTS(SELECT 1 FROM generation_versions gv
        WHERE gv.task_id=gt.id AND gv.workspace_id=gt.workspace_id AND final.id=ANY(gv.output_asset_ids))))`;

export function creationAssetAccess(alias: string, userParameter: string, allowShared = true) {
  const relation = assetTaskRelation(alias);
  return `((NOT EXISTS(SELECT 1 FROM generation_tasks t WHERE ${relation})
      AND NOT EXISTS(SELECT 1 FROM recreation_sessions r WHERE r.workspace_id=${alias}.workspace_id
        AND ${alias}.id=ANY(r.image_asset_ids) AND r.created_by IS DISTINCT FROM ${userParameter}::uuid))
    OR EXISTS(SELECT 1 FROM generation_tasks t WHERE ${relation} AND t.created_by=${userParameter})
    ${allowShared ? `OR EXISTS(SELECT 1 FROM resource_item_sources s JOIN resource_items i ON i.id=s.resource_id
      WHERE s.workspace_id=${alias}.workspace_id AND i.asset_id IN (${alias}.id,${alias}.source_asset_id)
      AND ${sharedGenerationSource})` : ''})`;
}

export async function creationPrivacyGuard(request: FastifyRequest) {
  const route = request.routeOptions.url ?? '';
  // Retire shared brief writes, not unrelated image-preparation operations.
  const legacyBriefWrite = request.method === 'PUT' && (route === '/api/v1/fission-pipeline/products/:id'
    || route === '/api/v1/fission-pipeline/products/:id/images');
  if(legacyBriefWrite){
    await workspaceUser(request);
    throw new HttpError(409,'BATCH_CONTROL_REQUIRED','请刷新页面，在本次创作任务内保存商品资料');
  }
  const params = request.params as { id?: string };
  const taskRoute = route.startsWith('/api/v1/generation-tasks/:id')
    || route.startsWith('/api/v1/fission-pipeline/transcripts/:id');
  const recreationRoute = route.startsWith('/api/v1/recreation-sessions/:id');
  const assetRoute = route.startsWith('/api/v1/assets/:id');
  if (!taskRoute && !recreationRoute && !assetRoute) return;
  const user = await workspaceUser(request);
  if (taskRoute || recreationRoute) {
    const table = taskRoute ? 'generation_tasks' : 'recreation_sessions';
    const found = await query(`SELECT 1 FROM ${table} WHERE id=$1 AND workspace_id=$2 AND created_by=$3`,
      [params.id, user.workspaceId, user.id]);
    if (!found?.rowCount) throw new HttpError(404, taskRoute ? 'TASK_NOT_FOUND' : 'RECREATION_SESSION_NOT_FOUND');
  } else {
    const read = request.method === 'GET' || route.endsWith('/resource-center');
    const found = await query(`SELECT 1 FROM assets a WHERE a.id=$1 AND a.workspace_id=$2
      AND ${creationAssetAccess('a', '$3', read)}`, [params.id, user.workspaceId, user.id]);
    if (!found?.rowCount) throw new HttpError(404, 'ASSET_NOT_FOUND');
  }
}
