import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { audit, HttpError, idParams, uuidSchema, workspaceUser, writerRoles } from '../infrastructure/http.js';
import { withTransaction } from '../infrastructure/postgres.js';
import { ok } from '../types.js';
import { sharedCatalogueWorkspaceId } from './product-selection/shared-catalogue.js';
import { registerResourceHealthRoutes } from './resource-center-health.js';
import { registerResourceObjectRoutes } from './resource-object-integrity.js';
import { validResourceSources } from './resource-center-permissions.js';
import { imageGroupProjection, registerImageSimilarityRoutes, updateImageGroupState } from './resource-image-groups.js';
import {updateVideoGroupState} from './resource-video-identity.js';
import {readVideoCover} from './resource-video-presentation.js';
import {resourceRetentionDays} from './resource-retention.js';
import {generationVideoSql, readyGenerationVideoSql} from './resource-generation-outputs.js';

// All three read endpoints use this permission projection. A library relationship never grants media access.
export const resourceProjection = `${validResourceSources}, personal_sources AS (
  SELECT resource_id,min(retention_saved_at) AS saved_at,array_agg(DISTINCT source_type) AS source_types,
    (array_agg(source_id ORDER BY created_at DESC,id) FILTER(WHERE source_type IN ('favorite','like')))[1] AS favorite_material_id,
    (array_agg(source_snapshot->>'productId' ORDER BY created_at DESC,id) FILTER(WHERE source_type='snapshot'))[1] AS snapshot_product_id,
    bool_or(source_type='generation' AND user_id=$2) AS own_generation,
    jsonb_agg(jsonb_build_object('type',source_type,'id',CASE WHEN user_id=$2 THEN source_id END,'slot',CASE WHEN user_id=$2 THEN source_slot END,'createdAt',created_at,'context',CASE WHEN user_id=$2 THEN source_snapshot ELSE '{}'::jsonb END)
      ORDER BY created_at,source_type,source_id) AS sources
  FROM valid_sources GROUP BY resource_id
), raw_visible AS (
  SELECT i.id,i.category,COALESCE(us.title_override,i.title) AS title,
    CASE WHEN a.workspace_id=$1 THEN a.id ELSE NULL END AS "assetId",
    CASE WHEN v.workspace_id=$1 THEN v.id ELSE ps.favorite_material_id END AS "materialId",
    CASE WHEN ps.own_generation THEN i.generation_task_id ELSE NULL END AS "generationTaskId",
    i.variant_index AS "variantIndex",i.subtype,
    (SELECT max(gv.version) FROM generation_versions gv WHERE gv.task_id=gt.id AND i.asset_id=ANY(gv.output_asset_ids)) AS "generationVersion",
    us.hidden_at AS "hiddenAt",gt.status AS "taskStatus",gt.progress AS progress,
    gt.provider_result->'metadata'->'progressInfo' AS "progressInfo",
    NULL::text AS "taskError",fb.id AS "batchId",CASE WHEN fb.id IS NOT NULL THEN bt.item_id END AS "batchItemId",
    fb.recreation_session_id AS "recreationSessionId",bt.revision,
    CASE WHEN v.workspace_id=$1 THEN v.product_id WHEN ps.own_generation THEN gt.product_id ELSE ps.snapshot_product_id::uuid END AS "productId",
    ps.saved_at AS "savedAt",ps.saved_at::text AS cursor_at,i.created_at AS "createdAt",ps.source_types,ps.sources,
    'favorite'=ANY(ps.source_types) AS favorite,'like'=ANY(ps.source_types) AS liked,
    a.width,a.height,a.duration_seconds AS "durationSeconds",a.mime_type AS "mimeType",a.byte_size AS "byteSize",
    (SELECT ca.id FROM assets ca WHERE ca.workspace_id=$1 AND ca.source_asset_id=a.id
      AND a.workspace_id=$1 AND ca.asset_type='thumbnail' AND ca.mime_type LIKE 'image/%'
      AND ca.status='ready' AND ca.deleted_at IS NULL AND ca.byte_size>0
      ORDER BY ca.created_at DESC,ca.id DESC LIMIT 1) AS "coverAssetId",
    CASE WHEN i.generation_task_id IS NOT NULL AND i.asset_id IS NULL THEN
      CASE WHEN gt.status='failed' THEN 'failed' WHEN gt.status='cancelled' THEN 'cancelled'
        WHEN gt.status='succeeded' THEN 'unavailable' ELSE 'processing' END
      WHEN a.deleted_at IS NOT NULL OR a.status='deleted' OR object_check.status IN ('missing','size-mismatch')
        OR (i.category='image' AND image_fp.object_available=false AND COALESCE(object_check.status,'')<>'present') THEN 'unavailable'
      WHEN a.status='rejected' THEN 'failed'
      WHEN i.generation_task_id IS NOT NULL AND a.metadata->'mediaValidation' IS NOT NULL
        AND COALESCE(a.metadata->'mediaValidation'->>'status','')<>'passed' THEN 'unavailable'
      WHEN a.status IN ('scanning','transcoding') THEN 'processing'
      WHEN COALESCE(a.metadata->>'requiresIngest','false')='true' THEN 'pending'
      WHEN a.status='ready' AND a.byte_size>0 THEN 'ready'
      WHEN COALESCE(v.metadata->>'requiresIngest','false')='true' THEN 'pending'
      WHEN v.metadata->>'downloadStatus' IN ('failed','error') THEN 'failed'
      ELSE 'pending' END AS status
  FROM resource_items i JOIN personal_sources ps ON ps.resource_id=i.id
  LEFT JOIN resource_user_state us ON us.workspace_id=i.workspace_id AND us.resource_id=i.id AND us.user_id=$2
  LEFT JOIN video_materials v ON v.id=i.material_id
  LEFT JOIN assets a ON a.id=COALESCE(i.asset_id,v.asset_id)
  LEFT JOIN image_fingerprints image_fp ON image_fp.workspace_id=$1 AND image_fp.asset_id=a.id
  LEFT JOIN resource_object_checks object_check ON object_check.workspace_id=$1 AND object_check.asset_id=a.id
    AND object_check.bucket=a.bucket AND object_check.object_key=a.object_key AND object_check.expected_bytes=a.byte_size
  LEFT JOIN generation_tasks gt ON gt.id=i.generation_task_id AND gt.workspace_id=$1 AND gt.created_by=$2
  LEFT JOIN fission_batch_tasks bt ON bt.task_id=gt.id AND bt.workspace_id=$1
  LEFT JOIN fission_batches fb ON fb.id=bt.batch_id AND fb.workspace_id=$1 AND fb.created_by=$2 AND fb.deleted_at IS NULL
  WHERE i.workspace_id=$1 AND (i.generation_task_id IS NULL
    OR (i.asset_id IS NOT NULL AND ${generationVideoSql()}))
)${imageGroupProjection}`;
const projection=resourceProjection;

type Filters = {
  category?: string; q?: string; source?: string; status?: string; productId?: string; snapshotId?: string; generationTaskId?:string; visibility?:'visible'|'hidden';
  from?: string; to?: string; sort?: 'newest' | 'oldest'; cursor?: string; pageSize?: number;
};
type ItemRow = Record<string,unknown> & {id:string; cursor_at:string; status:string; source_types:string[]};
const sourceTypes = ['upload','manual','favorite','like','snapshot','generation'];
const querySchema = { type:'object',additionalProperties:false,properties:{
  category:{type:'string',enum:['image','video','ai-video']}, q:{type:'string',maxLength:200},
  source:{type:'string',enum:sourceTypes},status:{type:'string',enum:['ready','pending','processing','failed','cancelled','unavailable']},
  visibility:{type:'string',enum:['visible','hidden']},
  productId:uuidSchema,snapshotId:uuidSchema,generationTaskId:uuidSchema,from:{type:'string',format:'date-time'},to:{type:'string',format:'date-time'},
  sort:{type:'string',enum:['newest','oldest']},cursor:{type:'string',maxLength:1024},pageSize:{type:'integer',minimum:1,maximum:100},
} };

function parameters(workspaceId:string,userId:string) { return [workspaceId,userId,sharedCatalogueWorkspaceId() ?? null] as unknown[]; }
function publicItem(row:ItemRow) {
  const { source_types,cursor_at,coverAssetId,visual_hash,content_hash,...item } = row;
  const ready = row.status==='ready';
  const expiresAt = new Date(new Date(row.savedAt as string).getTime()+resourceRetentionDays*86400000).toISOString();
  const coverUrl = row.category!=='image' && row.status==='unavailable' ? null
    : row.category==='image' && row.assetId ? '/api/v1/assets/'+row.assetId+'/content'
    : row.assetId ? '/api/v1/resource-center/items/'+row.id+'/cover'
    : coverAssetId ? '/api/v1/assets/'+coverAssetId+'/content'
    : row.materialId ? '/api/v1/video-materials/'+row.materialId+'/cover' : null;
  const workspaceUrl=row.batchId ? (row.recreationSessionId?'/recreation':'')+'/content-fission/batches/'+row.batchId+
    '?itemId='+row.batchItemId+'&taskId='+row.generationTaskId : row.generationTaskId ? '/generation-tasks?taskId='+row.generationTaskId : null;
  return {...item,expiresAt,coverUrl,workspaceUrl,permittedActions:{preview:ready && Boolean(row.assetId || row.materialId),
    download:ready && Boolean(row.assetId),openWorkspace:Boolean(row.generationTaskId)}};
}
function filterSql(filters:Filters,values:unknown[]) {
  const clauses:string[]=[filters.visibility==='hidden' ? '"hiddenAt" IS NOT NULL' : '"hiddenAt" IS NULL'];
  const param=(value:unknown)=>{values.push(value);return '$'+values.length;};
  if(filters.category) clauses.push('category='+param(filters.category));
  if(filters.q?.trim()) clauses.push('position(lower('+param(filters.q.trim())+') in lower(title))>0');
  if(filters.status) clauses.push('status='+param(filters.status));
  if(filters.generationTaskId)clauses.push(`EXISTS(SELECT 1 FROM jsonb_array_elements(sources) gs WHERE gs->>'type'='generation' AND gs->>'id'=${param(filters.generationTaskId)})`);
  if(filters.source||filters.productId||filters.snapshotId){
    const predicates:string[]=[];
    if(filters.source)predicates.push("s->>'type'="+param(filters.source));
    if(filters.productId)predicates.push("(s->'context'->>'productId'="+param(filters.productId)+" OR (category<>'image' AND \"productId\"="+param(filters.productId)+'::uuid))');
    if(filters.snapshotId)predicates.push("s->>'type'='snapshot' AND s->>'id'="+param(filters.snapshotId));
    clauses.push('EXISTS(SELECT 1 FROM jsonb_array_elements(sources) s WHERE '+predicates.join(' AND ')+')');
  }
  if(filters.from) clauses.push('"savedAt">='+param(filters.from)+'::timestamptz');
  if(filters.to) clauses.push('"savedAt"<='+param(filters.to)+'::timestamptz');
  if(filters.from && filters.to && Date.parse(filters.from)>Date.parse(filters.to)) throw new HttpError(400,'INVALID_DATE_RANGE');
  return clauses.length ? ' WHERE '+clauses.join(' AND ') : '';
}
function parseCursor(cursor:string,sort:string) {
  try {
    const value=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')) as Record<string,unknown>;
    if(value.sort!==sort || typeof value.at!=='string' || !Number.isFinite(Date.parse(value.at))
      || typeof value.id!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)) throw Error();
    return {at:value.at,id:value.id};
  } catch { throw new HttpError(400,'INVALID_RESOURCE_CURSOR'); }
}
async function readOnly<T>(callback:(client:PoolClient)=>Promise<T>) {
  return withTransaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return callback(client);
  });
}

export async function registerResourceCenterRoutes(app:FastifyInstance) {
  app.get<{Params:{id:string}}>('/api/v1/resource-center/items/:id/cover',{schema:{params:idParams}},async(request,reply)=>{
    const user=await workspaceUser(request);
    const item=await readOnly(async client=>(await client.query<ItemRow>(projection+' SELECT * FROM visible WHERE id=$4',
      [...parameters(user.workspaceId,user.id),request.params.id])).rows[0]);
    if(!item||!item.assetId||item.category==='image')throw new HttpError(404,'RESOURCE_NOT_FOUND');
    const cover=await readVideoCover(user.workspaceId,String(item.assetId));
    reply.header('Cache-Control','private, max-age=300').header('X-Content-Type-Options','nosniff');
    return reply.type(cover.mimeType).send(cover.bytes);
  });
  registerResourceHealthRoutes(app);
  registerResourceObjectRoutes(app);
  registerImageSimilarityRoutes(app,projection,publicItem);
  app.get('/api/v1/resource-center/active-generations',async request=>{
    const user=await workspaceUser(request);
    return ok(request,await readOnly(async client=>{
      const result=await client.query<{id:string}>(`SELECT id FROM generation_tasks
        WHERE workspace_id=$1 AND created_by=$2 AND task_type IN ('product-video','batch-fission')
          AND status IN ('queued','running') ORDER BY created_at DESC,id DESC LIMIT 65`,[user.workspaceId,user.id]);
      return {items:result.rows.slice(0,64),hasMore:result.rows.length>64};
    }));
  });
  app.post<{Body:{ids:string[]}}>('/api/v1/resource-center/asset-status',{schema:{body:{type:'object',additionalProperties:false,required:['ids'],
    properties:{ids:{type:'array',minItems:1,maxItems:100,uniqueItems:true,items:uuidSchema}}}}},async request=>{
    const user=await workspaceUser(request);
    return ok(request,await readOnly(async client=>{
      const rows=await client.query(projection+' SELECT DISTINCT unnest("assetIds") AS id FROM visible WHERE "hiddenAt" IS NULL AND "assetIds" && $4::uuid[]',
        [...parameters(user.workspaceId,user.id),request.body.ids]);
      return {savedAssetIds:rows.rows.map(row=>row.id as string)};
    }));
  });
  app.post<{Body:{ids:string[];action:'hide'|'restore'}}>('/api/v1/resource-center/manage',{schema:{body:{
    type:'object',additionalProperties:false,required:['ids','action'],properties:{
      ids:{type:'array',minItems:1,maxItems:100,uniqueItems:true,items:uuidSchema},action:{type:'string',enum:['hide','restore']}}}}},async request=>{
    const user=await workspaceUser(request,writerRoles);
    return ok(request,await withTransaction(async client=>{
      const allowed=await client.query<ItemRow>(projection+' SELECT * FROM visible WHERE id=ANY($4::uuid[])',
        [...parameters(user.workspaceId,user.id),request.body.ids]);
      const found=new Set(allowed.rows.map(row=>row.id));
      for(const row of allowed.rows){
        await updateImageGroupState(client,user.workspaceId,user.id,row.id,{action:request.body.action});
        const videoGroup=await updateVideoGroupState(client,user.workspaceId,user.id,row.id,{action:request.body.action});
        if(!videoGroup)await client.query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,hidden_at)
          VALUES($1,$2,$3,CASE WHEN $4='hide' THEN now() ELSE NULL END)
          ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET hidden_at=EXCLUDED.hidden_at,updated_at=now()`,
        [user.workspaceId,user.id,row.id,request.body.action]);
        await audit(client,user.workspaceId,user.id,'resource.'+request.body.action,'resource_item',row.id,request.requestId);
      }
      return {succeeded:[...found],failed:request.body.ids.filter(id=>!found.has(id)).map(id=>({id,code:'RESOURCE_NOT_FOUND'}))};
    }));
  });
  app.patch<{Params:{id:string};Body:{title:string}}>('/api/v1/resource-center/items/:id',{schema:{params:idParams,body:{
    type:'object',additionalProperties:false,required:['title'],properties:{title:{type:'string',minLength:1,maxLength:200}}}}},async request=>{
    const user=await workspaceUser(request,writerRoles),title=request.body.title.trim();
    if(!title)throw new HttpError(400,'INVALID_RESOURCE_TITLE');
    return ok(request,await withTransaction(async client=>{
      const item=await client.query(projection+' SELECT id FROM visible WHERE id=$4',[...parameters(user.workspaceId,user.id),request.params.id]);
      if(!item.rowCount)throw new HttpError(404,'RESOURCE_NOT_FOUND');
      await updateImageGroupState(client,user.workspaceId,user.id,request.params.id,{title});
      const videoGroup=await updateVideoGroupState(client,user.workspaceId,user.id,request.params.id,{title});
      if(!videoGroup)await client.query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,title_override) VALUES($1,$2,$3,$4)
        ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET title_override=EXCLUDED.title_override,updated_at=now()`,
      [user.workspaceId,user.id,request.params.id,title]);
      await audit(client,user.workspaceId,user.id,'resource.rename','resource_item',request.params.id,request.requestId);
      return {id:request.params.id,title};
    }));
  });
  app.get<{Params:{id:string}}>('/api/v1/resource-center/generation/:id',{schema:{params:idParams}},async request=>{
    const user=await workspaceUser(request);
    return ok(request,await readOnly(async client=>{
      const task=(await client.query(`SELECT id,status,progress,created_at AS "createdAt" FROM generation_tasks
        WHERE id=$1 AND workspace_id=$2 AND created_by=$3 AND task_type IN ('product-video','batch-fission')`,
      [request.params.id,user.workspaceId,user.id])).rows[0];
      if(!task)throw new HttpError(404,'RESOURCE_NOT_FOUND');
      const items=await client.query<ItemRow>(projection+` SELECT * FROM visible WHERE ("generationTaskId"=$4 OR EXISTS(
        SELECT 1 FROM jsonb_array_elements(sources) s WHERE s->>'type'='generation' AND s->>'id'=$4::text)) AND "hiddenAt" IS NULL AND status='ready'`,
        [...parameters(user.workspaceId,user.id),task.id]);
      const outputs=(await client.query<{ready:number;total:number;expired:number}>(`SELECT
        count(*) FILTER(WHERE ${readyGenerationVideoSql()})::int AS ready,count(*)::int AS total,
        count(*) FILTER(WHERE EXISTS(SELECT 1 FROM resource_item_sources s JOIN resource_items r ON r.id=s.resource_id
          WHERE s.workspace_id=$1 AND s.user_id=$3 AND r.asset_id=a.id AND s.source_type='generation'
          GROUP BY s.resource_id HAVING min(s.created_at)+interval '${resourceRetentionDays} days'<=now()))::int AS expired
        FROM generation_tasks t JOIN assets a ON a.workspace_id=t.workspace_id
          AND (a.id=t.output_asset_id OR EXISTS(SELECT 1 FROM generation_versions v WHERE v.task_id=t.id AND a.id=ANY(v.output_asset_ids)))
        WHERE t.workspace_id=$1 AND t.id=$2 AND ${generationVideoSql()}`,[user.workspaceId,task.id,user.id])).rows[0];
      const saved=(await client.query<{count:number}>(projection+` SELECT count(DISTINCT ra.id)::int AS count FROM visible
        CROSS JOIN LATERAL unnest("assetIds") asset JOIN assets ra ON ra.id=asset AND ra.workspace_id=$1
        WHERE ${readyGenerationVideoSql('ra')} AND EXISTS(SELECT 1 FROM generation_tasks t WHERE t.id=$4
          AND (t.output_asset_id=ra.id OR EXISTS(SELECT 1 FROM generation_versions gv WHERE gv.task_id=t.id AND ra.id=ANY(gv.output_asset_ids))))
        AND ("generationTaskId"=$4 OR EXISTS(
          SELECT 1 FROM jsonb_array_elements(sources) s WHERE s->>'type'='generation' AND s->>'id'=$4::text))`,
        [...parameters(user.workspaceId,user.id),task.id])).rows[0].count;
      const outputState=saved>0&&saved>=outputs.ready?'saved':outputs.expired>0&&outputs.expired>=outputs.ready?'expired':
        outputs.ready>0?'pending':outputs.total>0?'unavailable':task.status==='succeeded'?'missing':'none';
      return {...task,items:items.rows.map(publicItem),savedCount:saved,outputState};
    }));
  });
  app.get<{Querystring:Filters}>('/api/v1/resource-center/items',{schema:{querystring:querySchema}},async request=>{
    const user=await workspaceUser(request);
    const filters=request.query,sort=filters.sort ?? 'newest',pageSize=filters.pageSize ?? 24;
    const direction=sort==='oldest' ? 'ASC' : 'DESC';
    const values=parameters(user.workspaceId,user.id),where=filterSql(filters,values);
    return ok(request,await readOnly(async client=>{
      const count=await client.query<{total:number}>(projection+' SELECT count(*)::int AS total FROM visible'+where,values);
      let pageWhere=where;
      if(filters.cursor) {
        const cursor=parseCursor(filters.cursor,sort);
        values.push(cursor.at,cursor.id);
        pageWhere+=(where ? ' AND ' : ' WHERE ')+`("savedAt",id) `+(sort==='oldest'?'>':'<')+` ($`+(values.length-1)+`::timestamptz,$`+values.length+'::uuid)';
      }
      values.push(pageSize+1);
      const result=await client.query<ItemRow>(projection+' SELECT * FROM visible'+pageWhere+
        ' ORDER BY "savedAt" '+direction+',id '+direction+' LIMIT $'+values.length,values);
      const hasMore=result.rows.length>pageSize,rows=result.rows.slice(0,pageSize),last=rows.at(-1);
      return {items:rows.map(publicItem),total:count.rows[0].total,pageInfo:{hasMore,
        nextCursor:hasMore && last ? Buffer.from(JSON.stringify({at:last.cursor_at,id:last.id,sort})).toString('base64url') : null}};
    }));
  });
  app.get('/api/v1/resource-center/summary',async request=>{
    const user=await workspaceUser(request);
    return ok(request,await readOnly(async client=>{
      const result=await client.query<{category:string;status:string;count:number}>(projection+
        ' SELECT category,status,count(*)::int AS count FROM visible WHERE "hiddenAt" IS NULL GROUP BY category,status',parameters(user.workspaceId,user.id));
      const categories:Record<string,number>={image:0,video:0,'ai-video':0};
      const statuses:Record<string,Record<string,number>>={image:{},video:{},'ai-video':{}};
      for(const row of result.rows) {categories[row.category]+=row.count;statuses[row.category][row.status]=row.count;}
      return {categories,statuses,total:Object.values(categories).reduce((a,b)=>a+b,0)};
    }));
  });
  app.get<{Params:{id:string};Querystring:{visibility?:'visible'|'hidden'}}>('/api/v1/resource-center/items/:id',{schema:{params:idParams,
    querystring:{type:'object',additionalProperties:false,properties:{visibility:{type:'string',enum:['visible','hidden']}}}}},async request=>{
    const user=await workspaceUser(request);
    return ok(request,await readOnly(async client=>{
      const result=await client.query<ItemRow>(projection+' SELECT * FROM visible WHERE id=$4 AND "hiddenAt" IS '+(request.query.visibility==='hidden'?'NOT NULL':'NULL'),
        [...parameters(user.workspaceId,user.id),request.params.id]);
      if(!result.rows[0]) throw new HttpError(404,'RESOURCE_NOT_FOUND');
      return publicItem(result.rows[0]);
    }));
  });
}
