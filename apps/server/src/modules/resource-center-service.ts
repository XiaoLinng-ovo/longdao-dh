import type { PoolClient } from 'pg';
import { joinPersonalImageGroup } from './image-identity.js';
import { joinPersonalVideoGroup,updateVideoGroupState } from './resource-video-identity.js';
import { HttpError } from '../infrastructure/http.js';
import { resolveSharedVideo } from './product-selection/shared-catalogue.js';
import { resourceRetentionDays } from './resource-retention.js';

type ArchiveSource = {
  workspaceId: string; userId: string; type: 'upload' | 'manual' | 'favorite' | 'like' | 'snapshot' | 'generation';
  sourceId: string; slot?: string; restore?: boolean; createdAt?: string;
};
type ResourceInput = {
  key: string; category: 'image' | 'video' | 'ai-video'; title: string;
  assetId?: string | null; materialId?: string | null; taskId?: string | null;
  variantIndex?: number | null; subtype?: string | null;
};

async function archive(client: PoolClient, source: ArchiveSource, input: ResourceInput) {
  // Identity conflicts are resolved by the database, including concurrent saves by different users.
  await client.query(
    `INSERT INTO resource_items(workspace_id,canonical_key,category,title,asset_id,material_id,generation_task_id,variant_index,subtype)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
    [source.workspaceId,input.key,input.category,input.title,input.assetId ?? null,input.materialId ?? null,
      input.taskId ?? null,input.variantIndex ?? null,input.subtype ?? null]);
  const found = await client.query<{id: string}>(
    `SELECT id FROM resource_items WHERE workspace_id=$1
       AND (canonical_key=$2 OR ($3::uuid IS NOT NULL AND asset_id=$3))
     ORDER BY (canonical_key=$2) DESC LIMIT 1 FOR UPDATE`,
    [source.workspaceId,input.key,input.assetId ?? null]);
  const id = found.rows[0]?.id;
  if (!id) throw new Error('RESOURCE_IDENTITY_CONFLICT');
  if (source.restore) {
    const expired = await client.query(`SELECT 1 FROM resource_item_sources WHERE workspace_id=$1 AND user_id=$2 AND resource_id=$3
      HAVING min(created_at)+interval '${resourceRetentionDays} days'<=now()`, [source.workspaceId,source.userId,id]);
    if (expired.rowCount) throw new HttpError(410,'RESOURCE_EXPIRED','该资源已超过 15 天保留期，请重新上传文件');
  }
  await client.query(
    `UPDATE resource_items SET asset_id=COALESCE(asset_id,$3),material_id=COALESCE(material_id,$4),
       category=CASE WHEN $5::uuid IS NOT NULL THEN 'ai-video' ELSE category END,
       generation_task_id=COALESCE(generation_task_id,$5),variant_index=COALESCE(variant_index,$6),
       subtype=COALESCE(subtype,$7),title=CASE WHEN $5::uuid IS NOT NULL THEN $8 ELSE title END,
       updated_at=now() WHERE workspace_id=$1 AND id=$2`,
    [source.workspaceId,id,input.assetId ?? null,input.materialId ?? null,input.taskId ?? null,
      input.variantIndex ?? null,input.subtype ?? null,input.title]);
  await client.query(
    `INSERT INTO resource_item_sources(workspace_id,user_id,resource_id,source_type,source_id,source_slot,created_at)
     VALUES($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz,now()))
     ON CONFLICT(workspace_id,user_id,source_type,source_id,source_slot)
     DO UPDATE SET resource_id=EXCLUDED.resource_id,revoked_at=NULL`,
    [source.workspaceId,source.userId,id,source.type,source.sourceId,source.slot ?? '',source.createdAt ?? null]);
  if (source.restore) {
    await client.query(
      `INSERT INTO resource_user_state(workspace_id,user_id,resource_id) VALUES($1,$2,$3)
       ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET hidden_at=NULL,updated_at=now()`,
      [source.workspaceId,source.userId,id]);
  }
  if(input.category!=='image')await joinPersonalVideoGroup(client,source.workspaceId,source.userId,id,Boolean(source.restore));
  return id;
}

export async function archiveAsset(client: PoolClient, source: ArchiveSource, assetId: string, title?: string) {
  const result = await client.query<{assetType: 'image' | 'video'; title: string | null}>(
    `SELECT asset_type AS "assetType",metadata->>'resourceCenterTitle' AS title FROM assets
     WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL AND asset_type IN ('image','video')
       AND source_asset_id IS NULL AND COALESCE(metadata->>'kind','')<>'appeal-private'`, [source.workspaceId,assetId]);
  const asset = result.rows[0];
  if (!asset) return undefined;
  const id = await archive(client,source,{key:`asset:`+assetId,category:asset.assetType === 'image' ? 'image' : 'video',
    title:asset.assetType === 'image' ? '图片' : '视频素材',assetId});
  const groupId=asset.assetType === 'image' ? await joinPersonalImageGroup(client,source.workspaceId,source.userId,id,Boolean(source.restore)) : undefined;
  if (source.type === 'manual' && title?.trim()) {
    await client.query(
      `INSERT INTO resource_user_state(workspace_id,user_id,resource_id,title_override) VALUES($1,$2,$3,$4)
       ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET title_override=EXCLUDED.title_override,updated_at=now()`,
      [source.workspaceId,source.userId,id,title.trim()]);
    if(groupId)await client.query('UPDATE resource_image_groups SET title_override=$4,revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND user_id=$2 AND id=$3',[source.workspaceId,source.userId,groupId,title.trim()]);
    if(asset.assetType==='video'){
      const videoGroupId=await joinPersonalVideoGroup(client,source.workspaceId,source.userId,id,Boolean(source.restore));
      await updateVideoGroupState(client,source.workspaceId,source.userId,videoGroupId,{title:title.trim()});
    }
  }
  return id;
}

export async function archiveMaterial(client: PoolClient, source: ArchiveSource, materialId: string) {
  const shared = await resolveSharedVideo(source.workspaceId,materialId,client);
  const result = await client.query<{
    id: string; workspaceId: string; assetId: string | null; title: string; metadata: Record<string,unknown>;
  }>(
    `SELECT id,workspace_id AS "workspaceId",asset_id AS "assetId",title,metadata FROM video_materials
     WHERE id=$1 AND (workspace_id=$2 OR id=$3) AND metadata->>'archivedAt' IS NULL FOR SHARE`,
    [materialId,source.workspaceId,shared?.id ?? null]);
  const video = result.rows[0];
  if (!video) throw new HttpError(404,'NOT_FOUND','素材不存在或无权访问');
  const ownAssetId = video.workspaceId === source.workspaceId ? video.assetId : null;
  // A verified workspace reference and its catalogue original share the same logical identity.
  let canonicalMaterialId = video.id;
  if (ownAssetId && video.metadata.storageReuse === 'shared_reference' && typeof video.metadata.sharedMaterialId === 'string') {
    const original = await client.query<{id:string}>(
      `SELECT v.id FROM video_materials v JOIN assets a ON a.id=v.asset_id
       JOIN assets local ON local.id=$1 AND local.workspace_id=$2 AND local.storage_object_id=a.storage_object_id
       WHERE v.id::text=$3 AND v.workspace_id<>$2`,
      [ownAssetId,source.workspaceId,video.metadata.sharedMaterialId]);
    canonicalMaterialId = original.rows[0]?.id ?? video.id;
  }
  if (ownAssetId) await syncMaterialResource(client,source.workspaceId,canonicalMaterialId,ownAssetId);
  const existing = await client.query<{id:string; canonicalKey:string}>(
    `SELECT id,canonical_key AS "canonicalKey" FROM resource_items WHERE workspace_id=$1
       AND (material_id=$2 OR canonical_key=$3 OR ($4::uuid IS NOT NULL AND asset_id=$4))
     ORDER BY (canonical_key=$3) DESC LIMIT 1`,
    [source.workspaceId,video.id,'material:'+canonicalMaterialId,ownAssetId]);
  const key = existing.rows[0]?.canonicalKey ?? (canonicalMaterialId !== video.id || !ownAssetId
    ? 'material:'+canonicalMaterialId : 'asset:'+ownAssetId);
  const id = await archive(client,source,{key,category:'video',title:video.title,
    assetId:ownAssetId,materialId:canonicalMaterialId});
  // The material's title is business data; personal renames remain in resource_user_state.
  await client.query('UPDATE resource_items SET title=$3 WHERE workspace_id=$1 AND id=$2', [source.workspaceId,id,video.title]);
  return joinPersonalVideoGroup(client,source.workspaceId,source.userId,id,Boolean(source.restore));
}

export async function revokeFavoriteSource(client: PoolClient, workspaceId: string, userId: string, materialId: string) {
  return revokeVideoMarkSource(client, workspaceId, userId, materialId, 'favorite');
}

/** Ingest binds bytes to an existing personal resource without inventing a new save reason. */
export async function syncMaterialResource(client: PoolClient, workspaceId: string, materialId: string, assetId: string, preserveAssetResource = false) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['resource-material:'+workspaceId+':'+materialId]);
  let target=(await client.query<{id:string}>(`SELECT id FROM resource_items WHERE workspace_id=$1
    AND (material_id::text=$2 OR canonical_key='material:' || $2) ORDER BY created_at,id LIMIT 1 FOR UPDATE`,
  [workspaceId,materialId])).rows[0];
  if (!target) return;
  let duplicate=(await client.query<{id:string}>(
    'SELECT id FROM resource_items WHERE workspace_id=$1 AND asset_id=$2 AND id<>$3 FOR UPDATE',[workspaceId,assetId,target.id])).rows[0];
  if (duplicate) {
    // Reuse keeps the selected resource's identity, including its AI generation lineage.
    if (preserveAssetResource) [target, duplicate] = [duplicate, target];
    await client.query('UPDATE resource_item_sources SET resource_id=$2 WHERE resource_id=$1',[duplicate.id,target.id]);
    await client.query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,title_override,hidden_at)
      SELECT workspace_id,user_id,$2,title_override,hidden_at FROM resource_user_state WHERE resource_id=$1
      ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET
        title_override=COALESCE(resource_user_state.title_override,EXCLUDED.title_override),
        hidden_at=COALESCE(resource_user_state.hidden_at,EXCLUDED.hidden_at)`,[duplicate.id,target.id]);
    await client.query('DELETE FROM resource_items WHERE id=$1',[duplicate.id]);
  }
  await client.query('UPDATE resource_items SET asset_id=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2',[workspaceId,target.id,assetId]);
}

export async function revokeVideoMarkSource(client: PoolClient, workspaceId: string, userId: string, materialId: string, type: 'favorite' | 'like') {
  await client.query(
    `UPDATE resource_item_sources SET revoked_at=now()
     WHERE workspace_id=$1 AND user_id=$2 AND source_type=$4 AND source_id=$3 AND revoked_at IS NULL`,
    [workspaceId,userId,materialId,type]);
}

export async function archiveGenerationTask(client: PoolClient, workspaceId: string, taskId: string) {
  const task=(await client.query<{userId:string;createdAt:string;renderMode:string}>(
    `SELECT created_by AS "userId",created_at AS "createdAt",parameters->>'renderMode' AS "renderMode"
      FROM generation_tasks WHERE workspace_id=$1 AND id=$2 AND created_by IS NOT NULL
      AND task_type IN ('product-video','batch-fission') FOR UPDATE`,[workspaceId,taskId])).rows[0];
  if(!task)return;
  return archive(client,{workspaceId,userId:task.userId,type:'generation',sourceId:taskId,slot:'task',createdAt:task.createdAt},
    {key:'generation-task:'+taskId,category:'ai-video',title:'视频生成任务',taskId,subtype:task.renderMode??'rendered-video'});
}

export async function archiveCompletedGeneration(client: PoolClient, workspaceId: string, taskId: string) {
  await archiveGenerationTask(client,workspaceId,taskId);
  const result = await client.query<{
    userId:string; assetId:string; title:string; metadata:Record<string,unknown>; createdAt:string;
  }>(
    `SELECT t.created_by AS "userId",a.id AS "assetId",COALESCE(v.title,'生成视频') AS title,
       a.metadata,a.created_at AS "createdAt"
     FROM generation_tasks t JOIN assets a ON a.workspace_id=t.workspace_id
       AND (a.id=t.output_asset_id OR EXISTS(SELECT 1 FROM generation_versions gv
         WHERE gv.task_id=t.id AND a.id=ANY(gv.output_asset_ids)))
     LEFT JOIN LATERAL (SELECT title FROM video_materials WHERE asset_id=a.id AND workspace_id=t.workspace_id
       ORDER BY created_at,id LIMIT 1) v ON true
     WHERE t.workspace_id=$1 AND t.id=$2 AND t.created_by IS NOT NULL
       AND t.task_type IN ('product-video','batch-fission')
       AND a.asset_type='video' AND a.status='ready' AND a.byte_size>0 AND a.deleted_at IS NULL`,
    [workspaceId,taskId]);
  const ids: string[] = [];
  for (const row of result.rows) {
    const variant = Number(row.metadata.variantIndex);
    const id=await archive(client,{workspaceId,userId:row.userId,type:'generation',sourceId:taskId,
      slot:row.assetId,createdAt:row.createdAt}, {key:'asset:'+row.assetId,category:'ai-video',
      title:row.title,assetId:row.assetId,taskId,variantIndex:Number.isInteger(variant) && variant>0 ? variant : null,
      subtype:row.metadata.renderMode === 'source-remix' ? 'source-remix'
        : row.metadata.renderMode === 'ai-original' ? 'ai-original' : 'rendered-video'});
    await client.query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,hidden_at)
      SELECT us.workspace_id,us.user_id,$3,us.hidden_at FROM resource_user_state us JOIN resource_items ri ON ri.id=us.resource_id
      WHERE ri.workspace_id=$1 AND ri.canonical_key='generation-task:'||$2::text AND us.hidden_at IS NOT NULL
      ON CONFLICT(workspace_id,user_id,resource_id) DO NOTHING`,[workspaceId,taskId,id]);
    ids.push(id);
  }
  return ids;
}
