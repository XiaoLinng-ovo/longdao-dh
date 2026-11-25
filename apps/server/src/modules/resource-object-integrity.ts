import type { FastifyInstance } from 'fastify';
import { audit, uuidSchema, workspaceUser, writerRoles } from '../infrastructure/http.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { ok } from '../types.js';
import { sharedCatalogueWorkspaceId } from './product-selection/shared-catalogue.js';
import { validResourceSources } from './resource-center-permissions.js';

export type ObjectCheckStatus = 'present' | 'missing' | 'access-denied' | 'unreachable' | 'size-mismatch';
export type CheckableAsset = { id: string; workspaceId: string; bucket: string; objectKey: string; byteSize: string };
export async function inspectResourceObject(asset: CheckableAsset) {
  const checkedAt = new Date().toISOString();
  try {
    const head = await getObjectStorage().inspectObject(asset.bucket, asset.objectKey);
    return { status: (head ? String(head.byteSize) === asset.byteSize ? 'present' : 'size-mismatch' : 'missing') as ObjectCheckStatus,
      observedBytes: head?.byteSize ?? null, checkedAt };
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    return { status: (status === 403 ? 'access-denied' : 'unreachable') as ObjectCheckStatus, observedBytes: null, checkedAt };
  }
}

// Includes hidden personal resources, never another user's source or shared catalogue bytes.
const personalAssets = `${validResourceSources}, owned_assets AS (
  SELECT DISTINCT a.id,a.workspace_id AS "workspaceId",a.bucket,a.object_key AS "objectKey",a.byte_size::text AS "byteSize"
  FROM valid_sources s JOIN resource_items r ON r.id=s.resource_id AND r.workspace_id=$1
  LEFT JOIN video_materials v ON v.id=r.material_id
  JOIN assets a ON a.id=COALESCE(r.asset_id,v.asset_id) AND a.workspace_id=$1
  WHERE a.deleted_at IS NULL AND a.status='ready' AND a.byte_size>0
), checked_assets AS (
  SELECT a.*,c.status,c.checked_at AS "checkedAt",c.observed_bytes::text AS "observedBytes"
  FROM owned_assets a LEFT JOIN resource_object_checks c ON c.asset_id=a.id AND c.workspace_id=$1
    AND c.bucket=a.bucket AND c.object_key=a."objectKey" AND c.expected_bytes::text=a."byteSize"
)`;
const params = (workspaceId: string, userId: string) => [workspaceId,userId,sharedCatalogueWorkspaceId()];

export function registerResourceObjectRoutes(app: FastifyInstance) {
  app.get<{Querystring:{after?:string;pageSize:number}}>('/api/v1/resource-center/health/storage', {schema:{querystring:{type:'object',additionalProperties:false,properties:{after:uuidSchema,pageSize:{type:'integer',minimum:1,maximum:50,default:20}}}}}, async request => {
    const user=await workspaceUser(request);
    return ok(request,await withTransaction(async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const summary=(await client.query(personalAssets+` SELECT COALESCE(status,'unchecked') AS status,count(*)::int AS count FROM checked_assets GROUP BY status`,params(user.workspaceId,user.id))).rows;
      const rows=(await client.query(personalAssets+` SELECT id,status,"byteSize","observedBytes","checkedAt" FROM checked_assets
        WHERE ($4::uuid IS NULL OR id>$4) ORDER BY id LIMIT $5`,[...params(user.workspaceId,user.id),request.query.after??null,request.query.pageSize+1])).rows;
      const items=rows.slice(0,request.query.pageSize).map(row=>({...row,status:row.status??'unchecked'}));
      return {summary,items,pageInfo:{hasMore:rows.length>items.length,nextCursor:rows.length>items.length?items.at(-1)!.id:null}};
    }));
  });
  app.post<{Body:{assetIds:string[]}}>('/api/v1/resource-center/health/storage/check',{schema:{body:{type:'object',additionalProperties:false,required:['assetIds'],properties:{assetIds:{type:'array',minItems:1,maxItems:5,uniqueItems:true,items:uuidSchema}}}}},async request=>{
    const user=await workspaceUser(request,writerRoles);
    const allowed=await query<CheckableAsset>(personalAssets+' SELECT * FROM owned_assets WHERE id=ANY($4::uuid[])',[...params(user.workspaceId,user.id),request.body.assetIds]);
    // HEAD calls stay outside transactions; coordinates are trusted, not supplied by the user.
    const results=await Promise.all((allowed?.rows??[]).map(async asset=>({asset,check:await inspectResourceObject(asset)})));
    return ok(request,await withTransaction(async client=>{
      const items:{id:string;status:ObjectCheckStatus;observedBytes:number|null;checkedAt:string}[]=[];
      for(const {asset,check} of results){
        const saved=await client.query(personalAssets+` INSERT INTO resource_object_checks(asset_id,workspace_id,bucket,object_key,expected_bytes,observed_bytes,status,checked_at,checked_by)
          SELECT id,"workspaceId",bucket,"objectKey","byteSize"::bigint,$8,$9,$10,$2 FROM owned_assets
          WHERE id=$4 AND bucket=$5 AND "objectKey"=$6 AND "byteSize"=$7
          ON CONFLICT(asset_id) DO UPDATE SET bucket=EXCLUDED.bucket,object_key=EXCLUDED.object_key,expected_bytes=EXCLUDED.expected_bytes,
            observed_bytes=EXCLUDED.observed_bytes,status=EXCLUDED.status,checked_at=EXCLUDED.checked_at,checked_by=EXCLUDED.checked_by
          WHERE resource_object_checks.checked_at<=EXCLUDED.checked_at RETURNING asset_id`,
          [...params(user.workspaceId,user.id),asset.id,asset.bucket,asset.objectKey,asset.byteSize,check.observedBytes,check.status,check.checkedAt]);
        if(saved.rowCount){await audit(client,user.workspaceId,user.id,'resource.storage.check','asset',asset.id,request.requestId);items.push({id:asset.id,...check});}
      }
      return {items,failed:request.body.assetIds.filter(id=>!items.some(item=>item.id===id)).map(id=>({id,code:'RESOURCE_NOT_FOUND_OR_CHANGED'}))};
    }));
  });
}
