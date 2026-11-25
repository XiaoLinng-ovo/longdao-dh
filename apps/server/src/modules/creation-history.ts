import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { withTransaction } from '../infrastructure/postgres.js';
import { audit, HttpError, idParams, pageProperties, pageResult, workspaceUser, writerRoles } from '../infrastructure/http.js';
import type { GenerationUser } from './generation-task-create.js';
import { requiredFactCode } from '../infrastructure/fission-facts.js';
import { ok } from '../types.js';

const ownerScope = (user: GenerationUser) => user.id;

type Reader = (c: PoolClient, user: GenerationUser, id: string) => Promise<unknown>;
type ReusableTask = { id: string; item_id: string; stage: string; variant: number; revision: number; status: string };
type HistoryQuery = { page: number; pageSize: number; q?: string; kind?: string; status?: string; archived?: boolean; from?: string; to?: string };

// Activity includes all attempts; stage status only includes each latest attempt.
const summarySql = `WITH records AS (
  SELECT b.id,b.title,b.archived_at,origin.id AS copied_from_batch_id,b.created_at,
    EXISTS(SELECT 1 FROM fission_batch_tasks bt JOIN generation_tasks g ON g.id=bt.task_id
      WHERE bt.batch_id=b.id AND g.status IN ('queued','running')) AS has_active_tasks,
    CASE WHEN b.recreation_session_id IS NULL THEN 'product' ELSE 'recreation' END AS kind,
    COALESCE(NULLIF(b.title,''),NULLIF(s.name,''),NULLIF(i.name,''),'未命名创作') AS name,
    COALESCE(i.search_text,'') AS search_text,COALESCE(i.item_count,0)::int AS item_count,
    COALESCE(i.planned,0)::int AS planned,COALESCE(o.completed,0)::int AS completed,
    COALESCE(t.failed,0)::int AS failed,COALESCE(t.active,0)::int AS active,
    GREATEST(b.updated_at,i.updated_at,t.updated_at) AS last_activity,
    CASE WHEN b.stopped THEN 'stopped' WHEN b.paused THEN 'paused' WHEN t.active>0 THEN 'running'
      WHEN o.completed>=i.planned AND i.planned>0 THEN 'completed'
      WHEN t.failed>0 THEN CASE WHEN o.completed>0 THEN 'partial' ELSE 'failed' END
      WHEN o.completed>0 THEN 'partial' WHEN t.succeeded>0 OR i.has_draft THEN 'waiting' ELSE 'draft' END AS status
  FROM fission_batches b
  LEFT JOIN fission_batches origin ON origin.id=b.copied_from_batch_id AND origin.workspace_id=b.workspace_id
    AND origin.created_by=b.created_by AND origin.deleted_at IS NULL
  LEFT JOIN recreation_sessions s ON s.id=b.recreation_session_id AND s.workspace_id=b.workspace_id
  LEFT JOIN LATERAL (
    SELECT count(*) AS item_count,sum(x.variant_count) AS planned,max(x.updated_at) AS updated_at,
      (array_agg(COALESCE(p.title,v.title) ORDER BY x.position))[1] AS name,
      string_agg(COALESCE(p.title,'')||' '||COALESCE(v.title,''),' ') AS search_text,
      bool_or(x.draft<>'{}'::jsonb) AS has_draft
    FROM fission_batch_items x LEFT JOIN video_materials v ON v.id=x.source_video_id AND v.workspace_id=b.workspace_id
    LEFT JOIN products p ON p.id=x.product_id AND p.workspace_id=b.workspace_id WHERE x.batch_id=b.id
  ) i ON true
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER(WHERE g.status IN ('queued','running')) AS active,
      count(*) FILTER(WHERE g.status='failed' AND COALESCE(g.error_code,'')<>'${requiredFactCode}') AS failed,
      count(*) FILTER(WHERE g.status='succeeded') AS succeeded,
      (SELECT max(a.updated_at) FROM fission_batch_tasks h JOIN generation_tasks a ON a.id=h.task_id WHERE h.batch_id=b.id) AS updated_at
    FROM (SELECT DISTINCT ON(item_id,stage,variant) task_id FROM (
      SELECT task_id,item_id,stage,variant,revision FROM fission_batch_tasks WHERE batch_id=b.id
      UNION ALL SELECT task_id,item_id,stage,variant,revision FROM fission_batch_reused_tasks WHERE batch_id=b.id
      ) attempts JOIN generation_tasks g0 ON g0.id=attempts.task_id ORDER BY item_id,stage,variant,g0.created_at DESC,g0.id DESC) latest JOIN generation_tasks g ON g.id=latest.task_id
  ) t ON true
  LEFT JOIN LATERAL (
    SELECT count(DISTINCT v.id) AS completed FROM fission_batch_tasks bt JOIN generation_tasks g ON g.id=bt.task_id AND g.status='succeeded'
    JOIN video_materials v ON v.metadata->>'generationTaskId'=g.id::text AND v.workspace_id=b.workspace_id
    JOIN assets a ON a.id=v.asset_id AND a.workspace_id=b.workspace_id AND a.status='ready' AND a.deleted_at IS NULL
    WHERE bt.batch_id=b.id AND bt.stage='generate'
  ) o ON true
  WHERE b.workspace_id=$1 AND ($2::uuid IS NULL OR b.created_by=$2) AND b.deleted_at IS NULL
)`;

export async function registerCreationHistoryRoutes(app: FastifyInstance, read: Reader,
  tasksOf: (c: PoolClient, id: string) => Promise<ReusableTask[]>) {
  app.get<{ Querystring: HistoryQuery }>('/api/v1/creation-history', { schema: { querystring: {
    type: 'object', additionalProperties: false, properties: { ...pageProperties,
      q: { type: 'string', maxLength: 200 }, kind: { enum: ['product','recreation'] },
      status: { enum: ['draft','waiting','running','partial','failed','completed','paused','stopped'] },
      archived: { type: 'boolean', default: false }, from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' },
    },
  } } }, async request => {
    const user = await workspaceUser(request), { page,pageSize,q,kind,status,archived,from,to } = request.query;
    return ok(request, await withTransaction(async c => {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId,ownerScope(user),q?.trim() || null,kind ?? null,status ?? null,archived,from ?? null,to ?? null];
      const where = `WHERE (archived_at IS NOT NULL)=$6 AND ($4::text IS NULL OR kind=$4) AND ($5::text IS NULL OR status=$5)
        AND ($7::timestamptz IS NULL OR last_activity>=$7) AND ($8::timestamptz IS NULL OR last_activity<=$8)
        AND ($3::text IS NULL OR position(lower($3) in lower(name||' '||search_text||' '||id::text))>0 OR EXISTS(
          SELECT 1 FROM fission_batch_tasks bt WHERE bt.batch_id=records.id AND bt.task_id::text=$3) OR EXISTS(
          SELECT 1 FROM fission_batch_reused_tasks bt WHERE bt.batch_id=records.id AND bt.task_id::text=$3))`;
      const count = await c.query(summarySql+` SELECT count(*)::int AS n FROM records ${where}`,values);
      const rows = await c.query(summarySql+` SELECT id,name,kind,status,item_count AS "itemCount",planned,completed,failed,
        created_at AS "createdAt",last_activity AS "lastActivity",archived_at AS "archivedAt",
        copied_from_batch_id AS "copiedFromBatchId",has_active_tasks AS "hasActiveTasks"
        FROM records ${where} ORDER BY last_activity DESC,id DESC LIMIT $9 OFFSET $10`,[...values,pageSize,(page-1)*pageSize]);
      return pageResult(rows.rows,count.rows[0].n,page,pageSize);
    }));
  });

  app.get<{Querystring:{page:number;pageSize:number}}>('/api/v1/creation-preparations',{
    schema:{querystring:{type:'object',additionalProperties:false,properties:pageProperties}},
  },async request=>{
    const user=await workspaceUser(request),{page,pageSize}=request.query;
    return ok(request,await withTransaction(async c=>{
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const where=`WHERE s.workspace_id=$1 AND ($2::uuid IS NULL OR s.created_by=$2)
        AND NOT EXISTS(SELECT 1 FROM fission_batches b WHERE b.recreation_session_id=s.id)
        AND (cardinality(s.image_asset_ids)>0 OR s.appearance<>'' OR s.facts<>'[]'::jsonb OR EXISTS(
          SELECT 1 FROM video_materials v WHERE v.workspace_id=s.workspace_id AND v.metadata->>'recreationSessionId'=s.id::text))`;
      const count=await c.query(`SELECT count(*)::int AS n FROM recreation_sessions s ${where}`,[user.workspaceId,ownerScope(user)]);
      const rows=await c.query(`SELECT s.id,s.name,cardinality(s.image_asset_ids) AS "imageCount",s.updated_at AS "updatedAt",
        (SELECT count(*)::int FROM video_materials v WHERE v.workspace_id=s.workspace_id AND v.metadata->>'recreationSessionId'=s.id::text) AS "videoCount"
        FROM recreation_sessions s ${where} ORDER BY s.updated_at DESC,s.id DESC LIMIT $3 OFFSET $4`,[user.workspaceId,ownerScope(user),pageSize,(page-1)*pageSize]);
      return pageResult(rows.rows,count.rows[0].n,page,pageSize);
    }));
  });

  app.patch<{ Params: {id:string}; Body: { title?:string; archived?:boolean } }>('/api/v1/fission-batches/:id/metadata', {
    schema: { params: idParams, body: { type:'object',additionalProperties:false,minProperties:1,
      properties:{title:{type:'string',minLength:1,maxLength:120},archived:{type:'boolean'}} } },
  }, async request => {
    const user=await workspaceUser(request,writerRoles),title=request.body.title?.trim();
    if(title==='')throw new HttpError(400,'INVALID_TITLE','创作名称不能为空');
    return ok(request,await withTransaction(async c=>{
      const saved=await c.query(`UPDATE fission_batches SET title=COALESCE($4,title),
        archived_at=CASE WHEN $5::boolean IS NULL THEN archived_at WHEN $5 THEN now() ELSE NULL END,updated_at=now()
        WHERE id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR created_by=$3) AND deleted_at IS NULL RETURNING id`,[request.params.id,user.workspaceId,ownerScope(user),title??null,request.body.archived??null]);
      if(!saved.rowCount)throw new HttpError(404,'FISSION_BATCH_NOT_FOUND');
      await audit(c,user.workspaceId,user.id,'fission.batch.metadata','fission_batch',request.params.id,request.requestId);
      return {id:request.params.id};
    }));
  });

  app.delete<{Params:{id:string}}>('/api/v1/fission-batches/:id', {schema:{params:idParams}}, async request=>{
    const user=await workspaceUser(request,writerRoles), {id}=request.params;
    return ok(request,await withTransaction(async c=>{
      // Serialize deletion with task submission and dispatch for this batch.
      const batch=(await c.query<{deleted_at:Date|null}>(
        'SELECT deleted_at FROM fission_batches WHERE id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR created_by=$3) FOR UPDATE',
        [id,user.workspaceId,ownerScope(user)])).rows[0];
      if(!batch)throw new HttpError(404,'FISSION_BATCH_NOT_FOUND');
      if(batch.deleted_at)return {id};
      const active=await c.query(`SELECT 1 FROM fission_batch_tasks bt JOIN generation_tasks g ON g.id=bt.task_id
        WHERE bt.batch_id=$1 AND g.status IN ('queued','running') LIMIT 1`,[id]);
      if(active.rowCount)throw new HttpError(409,'FISSION_BATCH_ACTIVE','还有任务排队或执行中，请等待任务结束后再删除。');
      await c.query('UPDATE fission_batches SET deleted_at=now() WHERE id=$1',[id]);
      await audit(c,user.workspaceId,user.id,'fission.batch.delete','fission_batch',id,request.requestId);
      return {id};
    }));
  });

  app.get<{Params:{id:string};Querystring:{page:number;pageSize:number}}>('/api/v1/fission-batches/:id/history',{
    schema:{params:idParams,querystring:{type:'object',additionalProperties:false,properties:pageProperties}},
  },async request=>{
    const user=await workspaceUser(request),{page,pageSize}=request.query;
    return ok(request,await withTransaction(async c=>{
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const own=await c.query('SELECT id FROM fission_batches WHERE id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR created_by=$3) AND deleted_at IS NULL',[request.params.id,user.workspaceId,ownerScope(user)]);
      if(!own.rowCount)throw new HttpError(404,'FISSION_BATCH_NOT_FOUND');
      const all=`SELECT bt.task_id,bt.stage,bt.variant,bt.revision,i.position,false AS reused FROM fission_batch_tasks bt JOIN fission_batch_items i ON i.id=bt.item_id WHERE bt.batch_id=$1
        UNION ALL SELECT bt.task_id,bt.stage,bt.variant,bt.revision,i.position,true AS reused FROM fission_batch_reused_tasks bt JOIN fission_batch_items i ON i.id=bt.item_id WHERE bt.batch_id=$1`;
      const count=await c.query(`SELECT count(*)::int AS n FROM (${all}) t`,[request.params.id]);
      const rows=await c.query(`SELECT g.id,t.stage,t.variant,t.revision,t.position,t.reused,g.status,g.progress,
        g.error_code AS "errorCode",g.error_message AS error,g.created_at AS "createdAt",g.updated_at AS "updatedAt"
        FROM (${all}) t JOIN generation_tasks g ON g.id=t.task_id AND g.workspace_id=$2
        ORDER BY g.created_at DESC,g.id DESC LIMIT $3 OFFSET $4`,[request.params.id,user.workspaceId,pageSize,(page-1)*pageSize]);
      return pageResult(rows.rows,count.rows[0].n,page,pageSize);
    }));
  });

  app.post<{Params:{id:string};Body:{requestKey:string}}>('/api/v1/fission-batches/:id/copy',{
    schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['requestKey'],properties:{requestKey:{type:'string',minLength:1,maxLength:128}}}},
  },async request=>{
    const user=await workspaceUser(request,writerRoles);
    return ok(request,await withTransaction(async c=>{
      const original=(await c.query('SELECT * FROM fission_batches WHERE id=$1 AND workspace_id=$2 AND ($3::uuid IS NULL OR created_by=$3) AND deleted_at IS NULL FOR UPDATE',[request.params.id,user.workspaceId,ownerScope(user)])).rows[0];
      if(!original)throw new HttpError(404,'FISSION_BATCH_NOT_FOUND');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[user.workspaceId+user.id+request.body.requestKey]);
      const existing=(await c.query('SELECT id,copied_from_batch_id FROM fission_batches WHERE workspace_id=$1 AND created_by=$2 AND request_key=$3',[user.workspaceId,user.id,request.body.requestKey])).rows[0];
      if(existing){if(existing.copied_from_batch_id!==original.id)throw new HttpError(409,'IDEMPOTENCY_CONFLICT');return read(c,user,existing.id);}
      const snapshot=await read(c,user,original.id) as {items:Array<{id:string;draft:Record<string,unknown>}>};
      const items=(await c.query('SELECT * FROM fission_batch_items WHERE batch_id=$1 ORDER BY position',[original.id])).rows;
      let recreationId=original.recreation_session_id;
      if(recreationId){
        recreationId=(await c.query(`INSERT INTO recreation_sessions(workspace_id,created_by,name,appearance,facts,prohibited_claims,image_asset_ids,revision)
          SELECT workspace_id,$3,name,appearance,facts,prohibited_claims,image_asset_ids,revision FROM recreation_sessions WHERE id=$1 AND workspace_id=$2 RETURNING id`,[recreationId,user.workspaceId,user.id])).rows[0]?.id;
        if(!recreationId)throw new HttpError(409,'RECREATION_SESSION_NOT_FOUND');
      }
      const selection=createHash('sha256').update(JSON.stringify([items.map(i=>i.source_video_id),recreationId??null])).digest('hex');
      const copy=(await c.query(`INSERT INTO fission_batches(workspace_id,created_by,request_key,selection_key,recreation_session_id,title,copied_from_batch_id)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[user.workspaceId,user.id,request.body.requestKey,selection,recreationId,(original.title||'历史创作').slice(0,110)+' 副本',original.id])).rows[0];
      const tasks=await tasksOf(c,original.id);
      for(const item of items){
        const saved=snapshot.items.find(i=>i.id===item.id)?.draft??item.draft;
        const draft=Object.fromEntries(Object.entries(saved).filter(([key])=>['productBrief','requiredFacts','recreationPolicy','recreationOptions','storyboardOutput','advancedOpen','frameIndex','analysisByFrame'].includes(key)));
        if(item.draft.staleImageStoryboardId)draft.staleImageStoryboardId=item.draft.staleImageStoryboardId;
        const next=(await c.query(`INSERT INTO fission_batch_items(batch_id,workspace_id,source_video_id,product_id,position,variant_count,revision,draft)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING id`,[copy.id,user.workspaceId,item.source_video_id,item.product_id,item.position,item.variant_count,item.revision,JSON.stringify(draft)])).rows[0];
        for(const task of tasks.filter(t=>t.item_id===item.id&&t.status==='succeeded'&&t.stage!=='generate')){
          await c.query(`INSERT INTO fission_batch_reused_tasks(batch_id,item_id,workspace_id,task_id,stage,variant,revision) VALUES($1,$2,$3,$4,$5,$6,$7)`,[copy.id,next.id,user.workspaceId,task.id,task.stage,task.variant,task.revision]);
        }
      }
      await audit(c,user.workspaceId,user.id,'fission.batch.copy','fission_batch',copy.id,request.requestId);
      return read(c,user,copy.id);
    }));
  });
}
