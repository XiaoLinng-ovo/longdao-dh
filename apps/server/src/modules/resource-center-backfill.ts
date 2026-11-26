import type { PoolClient } from 'pg';
import { sharedCatalogueWorkspaceId } from './product-selection/shared-catalogue.js';
import { archiveAsset, archiveCompletedGeneration, archiveMaterial } from './resource-center-service.js';
import { readyGenerationVideoSql } from './resource-generation-outputs.js';

/** Read-only ownership audit. Historical writes are deliberately a separate rollout step. */
export async function previewResourceBackfill(client:PoolClient,workspaceId?:string) {
  const result=await client.query<{source:string;count:number;resources:number;indexedSources:number;missingSources:number}>(
    `WITH candidates AS (
      SELECT DISTINCT al.workspace_id,al.actor_user_id AS user_id,
        CASE WHEN al.action='asset.create' THEN 'upload' ELSE 'manual' END AS source,
        'asset:'||a.id AS identity,a.id AS source_id,''::text AS source_slot
      FROM audit_logs al JOIN assets a ON a.id=al.resource_id AND a.workspace_id=al.workspace_id
      WHERE ($1::uuid IS NULL OR al.workspace_id=$1) AND al.result='success' AND al.actor_user_id IS NOT NULL
        AND al.resource_type='asset' AND al.action IN ('asset.create','asset.resource-center.save')
        AND a.deleted_at IS NULL AND a.asset_type IN ('image','video') AND a.source_asset_id IS NULL
      UNION
      SELECT f.workspace_id,f.user_id,f.type,
        CASE WHEN v.workspace_id=f.workspace_id AND v.asset_id IS NOT NULL THEN 'asset:'||v.asset_id ELSE 'material:'||v.id END,f.material_id,''
      FROM (SELECT 'favorite' AS type,workspace_id,user_id,material_id FROM video_favorites
        UNION ALL SELECT 'like',workspace_id,user_id,material_id FROM video_likes) f JOIN video_materials v ON v.id=f.material_id
      LEFT JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
      WHERE ($1::uuid IS NULL OR f.workspace_id=$1) AND v.metadata->>'archivedAt' IS NULL
        AND (v.workspace_id=f.workspace_id OR (v.workspace_id=$2::uuid AND p.status='active'
          AND p.external_platform='doubao_search'
          AND (p.metadata->>'importedFrom'='final_products.json' OR p.metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1'))
          AND v.metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1')
          AND NOT EXISTS(SELECT 1 FROM workspace_settings ws WHERE ws.workspace_id=f.workspace_id AND ws.section='data-sources'
            AND ws.values->>'selectionCollectionResetAt' IS NOT NULL)))
      UNION
      SELECT t.workspace_id,t.created_by,'generation','asset:'||a.id,t.id,a.id::text
      FROM generation_tasks t JOIN assets a ON a.workspace_id=t.workspace_id
        AND (a.id=t.output_asset_id OR EXISTS(SELECT 1 FROM generation_versions gv
          WHERE gv.task_id=t.id AND a.id=ANY(gv.output_asset_ids)))
      WHERE ($1::uuid IS NULL OR t.workspace_id=$1) AND t.created_by IS NOT NULL
        AND t.task_type IN ('product-video','batch-fission') AND ${readyGenerationVideoSql()}
      UNION
      SELECT s.workspace_id,s.created_by,'snapshot','asset:'||si.image_asset_id,s.id,si.source_slot FROM selection_snapshots s
        JOIN selection_snapshot_items si ON si.snapshot_id=s.id WHERE ($1::uuid IS NULL OR s.workspace_id=$1)
          AND si.archive_status='ready' AND si.image_asset_id IS NOT NULL
    ) SELECT c.source,count(*)::int AS count,count(DISTINCT (c.workspace_id,c.user_id,c.identity))::int AS resources,
        count(rs.id)::int AS "indexedSources",(count(*)-count(rs.id))::int AS "missingSources"
      FROM candidates c LEFT JOIN resource_item_sources rs ON rs.workspace_id=c.workspace_id AND rs.user_id=c.user_id
        AND rs.source_type=CASE WHEN c.source='generation-task' THEN 'generation' ELSE c.source END
        AND rs.source_id=c.source_id AND rs.source_slot=c.source_slot AND rs.revoked_at IS NULL
      GROUP BY c.source ORDER BY c.source`,[workspaceId ?? null,sharedCatalogueWorkspaceId() ?? null]);
  const unknown=await client.query<{count:number}>(
    `SELECT count(*)::int AS count FROM assets a
     WHERE ($1::uuid IS NULL OR a.workspace_id=$1) AND a.deleted_at IS NULL
       AND a.asset_type IN ('image','video') AND a.source_asset_id IS NULL
       AND NOT EXISTS(SELECT 1 FROM audit_logs al WHERE al.workspace_id=a.workspace_id AND al.resource_id=a.id
         AND al.resource_type='asset' AND al.result='success' AND al.actor_user_id IS NOT NULL
         AND al.action IN ('asset.create','asset.resource-center.save'))
       AND NOT EXISTS(SELECT 1 FROM generation_tasks t WHERE t.workspace_id=a.workspace_id AND t.created_by IS NOT NULL
         AND t.task_type IN ('product-video','batch-fission')
         AND (t.output_asset_id=a.id OR EXISTS(SELECT 1 FROM generation_versions gv WHERE gv.task_id=t.id AND a.id=ANY(gv.output_asset_ids))))`,
    [workspaceId ?? null]);
  const snapshots=await client.query<{count:number}>(
    'SELECT count(*)::int AS count FROM selection_snapshots s WHERE ($1::uuid IS NULL OR workspace_id=$1) AND NOT EXISTS(SELECT 1 FROM selection_snapshot_items si WHERE si.snapshot_id=s.id)',[workspaceId ?? null]);
  return {mode:'dry-run' as const,writes:0,workspaceId:workspaceId ?? null,sources:result.rows,
    unknownOwnerAssets:unknown.rows[0].count,deferredSnapshots:snapshots.rows[0].count,
    notes:['来源统计不是可直接相加的卡片数；多来源会合并，公共库引用的精确合并在实际补录时校验。',
      '归属不明的资产不会分配给用户；旧快照没有历史图片时仅标记缺失，不会抓取当前图片冒充历史。']};
}

/** Bounded keyset checkpoint. Only proven ownership is accepted; no storage or generation calls. */
export async function applyResourceBackfill(client:PoolClient,workspaceId:string,limit=200,after='') {
  if(!workspaceId || !Number.isInteger(limit) || limit<1 || limit>1000)throw Error('INVALID_BACKFILL_SCOPE');
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['resource-backfill:'+workspaceId]);
  const candidates=await client.query<{key:string;type:'upload'|'manual'|'favorite'|'like'|'generation'|'snapshot'|'missing';userId:string;id:string;slot:string;assetId:string;createdAt:string}>(`
    WITH candidates AS (
      SELECT DISTINCT ON (al.actor_user_id,al.action,a.id) al.action||':'||al.actor_user_id||':'||a.id AS key,
        CASE WHEN al.action='asset.create' THEN 'upload' ELSE 'manual' END AS type,al.actor_user_id AS "userId",a.id,
        ''::text AS slot,a.id AS "assetId",min(al.created_at) OVER(PARTITION BY al.actor_user_id,al.action,a.id) AS "createdAt"
      FROM audit_logs al JOIN assets a ON a.id=al.resource_id AND a.workspace_id=al.workspace_id
      WHERE al.workspace_id=$1 AND al.result='success' AND al.actor_user_id IS NOT NULL AND al.resource_type='asset'
        AND al.action IN ('asset.create','asset.resource-center.save') AND a.deleted_at IS NULL
        AND a.asset_type IN ('image','video') AND a.source_asset_id IS NULL
      UNION ALL
      SELECT 'mark:'||f.type||':'||f.user_id||':'||f.material_id,f.type,f.user_id,f.material_id,'',NULL::uuid,f.created_at
      FROM (SELECT 'favorite' AS type,workspace_id,user_id,material_id,created_at FROM video_favorites
        UNION ALL SELECT 'like',workspace_id,user_id,material_id,created_at FROM video_likes) f
      JOIN video_materials v ON v.id=f.material_id AND v.metadata->>'archivedAt' IS NULL
      LEFT JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
      WHERE f.workspace_id=$1 AND (v.workspace_id=$1 OR (v.workspace_id=$4::uuid AND p.status='active'
        AND p.external_platform='doubao_search'
        AND (p.metadata->>'importedFrom'='final_products.json' OR p.metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1'))
        AND v.metadata->>'collectionFormat' IN ('buyin-creator-v1','buyin-csv-v1')
        AND NOT EXISTS(SELECT 1 FROM workspace_settings ws WHERE ws.workspace_id=$1 AND ws.section='data-sources'
          AND ws.values->>'selectionCollectionResetAt' IS NOT NULL)))
      UNION ALL
      SELECT 'task:'||t.id,'generation',t.created_by,t.id,'',NULL::uuid,t.created_at FROM generation_tasks t
        WHERE t.workspace_id=$1 AND t.created_by IS NOT NULL AND t.task_type IN ('product-video','batch-fission')
          AND EXISTS(SELECT 1 FROM assets a WHERE a.workspace_id=t.workspace_id AND ${readyGenerationVideoSql()}
            AND (a.id=t.output_asset_id OR EXISTS(SELECT 1 FROM generation_versions gv
              WHERE gv.task_id=t.id AND a.id=ANY(gv.output_asset_ids))))
      UNION ALL
      SELECT 'snapshot:'||s.id||':'||si.source_slot,'snapshot',s.created_by,s.id,si.source_slot,si.image_asset_id,si.created_at
        FROM selection_snapshots s JOIN selection_snapshot_items si ON si.snapshot_id=s.id
        WHERE s.workspace_id=$1 AND si.archive_status='ready' AND si.image_asset_id IS NOT NULL
      UNION ALL
      SELECT 'missing:'||s.id||':'||pid.id,'missing',s.created_by,s.id,pid.id::text,NULL::uuid,s.created_at
        FROM selection_snapshots s CROSS JOIN LATERAL unnest(s.product_ids) pid(id)
        WHERE s.workspace_id=$1
          AND NOT EXISTS(SELECT 1 FROM selection_snapshot_items si WHERE si.snapshot_id=s.id AND NOT si.historical_backfill)
          AND NOT EXISTS(SELECT 1 FROM selection_snapshot_items si WHERE si.snapshot_id=s.id AND si.source_slot=pid.id||':main')
    ) SELECT * FROM candidates WHERE key>$2 ORDER BY key LIMIT $3`,[workspaceId,after,limit,sharedCatalogueWorkspaceId()??null]);
  let missingCount=0,addedSources=0;
  for(const row of candidates.rows){
    if(row.type==='missing'){
      // These rows deliberately contain no current product data or retrievable image URL.
      const missing=await client.query(`INSERT INTO selection_snapshot_items(snapshot_id,product_id,product_snapshot,source_slot,archive_status,archive_error,historical_backfill)
        SELECT $1,p.id,jsonb_build_object('id',$2::text,'title','历史商品','imageSourceUrl',NULL,
          'historicalBackfill',true,'historicalDataUnavailable',true),$2::text||':main','missing','旧快照未固化当时图片和商品资料',true
        FROM (SELECT 1) seed LEFT JOIN products p ON p.id=$2::uuid
        ON CONFLICT(snapshot_id,source_slot) DO NOTHING`,[row.id,row.slot]);
      missingCount+=missing.rowCount??0;continue;
    }
    const previous=await client.query('SELECT id FROM resource_item_sources WHERE workspace_id=$1 AND user_id=$2 AND source_type=$3 AND source_id=$4',
      [workspaceId,row.userId,row.type,row.id]);
    const source={workspaceId,userId:row.userId,type:row.type,sourceId:row.id,slot:row.slot,createdAt:row.createdAt};
    if(row.type==='generation')await archiveCompletedGeneration(client,workspaceId,row.id);
    else if(row.type==='favorite'||row.type==='like')await archiveMaterial(client,source,row.id);
    else await archiveAsset(client,source,row.assetId);
    await client.query(`UPDATE resource_item_sources SET source_snapshot=source_snapshot||jsonb_build_object('historicalBackfill',true)
      WHERE workspace_id=$1 AND user_id=$2 AND source_type=$3 AND source_id=$4 AND NOT(id=ANY($5::uuid[]))`,
      [workspaceId,row.userId,row.type,row.id,previous.rows.map(item=>item.id)]);
    const current=await client.query('SELECT id FROM resource_item_sources WHERE workspace_id=$1 AND user_id=$2 AND source_type=$3 AND source_id=$4',
      [workspaceId,row.userId,row.type,row.id]);
    const existingIds=new Set(previous.rows.map(item=>item.id));
    addedSources+=current.rows.filter(item=>!existingIds.has(item.id)).length;
    if(row.type==='snapshot')await client.query(`UPDATE resource_item_sources rs SET source_snapshot=rs.source_snapshot||jsonb_build_object(
      'productId',si.product_snapshot->>'id','title',si.product_snapshot->>'title') FROM selection_snapshot_items si
      WHERE rs.workspace_id=$1 AND rs.user_id=$2 AND rs.source_type='snapshot' AND rs.source_id=$3 AND rs.source_slot=$4
        AND si.snapshot_id=rs.source_id AND si.source_slot=rs.source_slot AND NOT(rs.id=ANY($5::uuid[]))`,
      [workspaceId,row.userId,row.id,row.slot,previous.rows.map(item=>item.id)]);
  }
  const report={mode:'apply',workspaceId,scanned:candidates.rows.length,addedSources,
    missingSnapshotItems:missingCount,nextCursor:candidates.rows.length===limit?candidates.rows.at(-1)!.key:null};
  await client.query(`INSERT INTO audit_logs(workspace_id,action,resource_type,request_id,result,details)
    VALUES($1,'resource.backfill','resource_center',$2,'success',$3::jsonb)`,[workspaceId,'resource-backfill:'+crypto.randomUUID(),JSON.stringify(report)]);
  return report;
}
