import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { audit, HttpError, idParams, uuidSchema, workspaceUser, writerRoles } from '../infrastructure/http.js';
import { withTransaction } from '../infrastructure/postgres.js';
import { outboxEventTypes, outboxTopics } from '../infrastructure/outbox/events.js';
import { ok } from '../types.js';
import { archiveCompletedGeneration } from './resource-center-service.js';
import { readyGenerationVideoSql } from './resource-generation-outputs.js';
import { resourceRetentionDays } from './resource-retention.js';

// Hidden resources are intentionally indexed: personal visibility is not an archive failure.
const generationHealth = `WITH owned_tasks AS (
  SELECT id,status,created_at,EXISTS(SELECT 1 FROM resource_item_sources s JOIN resource_items r ON r.id=s.resource_id
    WHERE s.workspace_id=$1 AND s.user_id=$2 AND s.source_type='generation' AND s.source_id=generation_tasks.id
      AND r.asset_id IS NOT NULL GROUP BY s.resource_id HAVING min(s.created_at)+interval '${resourceRetentionDays} days'<=now()) AS output_expired
    FROM generation_tasks WHERE workspace_id=$1 AND created_by=$2
    AND task_type IN ('product-video','batch-fission')
), expected AS (
  SELECT t.id AS task_id,a.id::text AS slot,a.id AS asset_id FROM owned_tasks t JOIN assets a ON a.workspace_id=$1
    AND (a.id=(SELECT output_asset_id FROM generation_tasks WHERE id=t.id)
      OR EXISTS(SELECT 1 FROM generation_versions v WHERE v.task_id=t.id AND a.id=ANY(v.output_asset_ids)))
    WHERE ${readyGenerationVideoSql()}
), missing AS (
  SELECT e.task_id,count(*)::int AS missing FROM expected e WHERE NOT EXISTS(
      SELECT 1 FROM resource_item_sources s JOIN resource_items r ON r.workspace_id=s.workspace_id AND r.id=s.resource_id
      WHERE s.workspace_id=$1 AND s.user_id=$2 AND s.source_type='generation' AND s.source_id=e.task_id
        AND s.source_slot=e.slot AND s.revoked_at IS NULL
        AND r.asset_id=e.asset_id) GROUP BY e.task_id
), queues AS (
  SELECT t.id AS task_id,count(*)::int AS count,bool_or(e.status='dead') AS dead,max(e.attempts)::int AS attempts
    FROM owned_tasks t JOIN outbox_events e ON e.workspace_id=$1 AND e.payload->>'taskId'=t.id::text
      AND e.topic=$3 AND e.event_type=$4 AND e.status IN ('pending','failed','dead') GROUP BY t.id
), issues AS (
  SELECT t.id,t.status,t.created_at AS "createdAt",COALESCE(m.missing,0) AS "missingSources",
    COALESCE(q.count,0) AS "recoveryEvents",COALESCE(q.dead,false) AS "recoveryExhausted",COALESCE(q.attempts,0) AS attempts,
    (t.status='succeeded' AND NOT t.output_expired AND NOT EXISTS(SELECT 1 FROM expected e WHERE e.task_id=t.id)) AS "outputMissing"
    FROM owned_tasks t LEFT JOIN missing m ON m.task_id=t.id LEFT JOIN queues q ON q.task_id=t.id
    WHERE m.missing>0 OR q.count>0 OR (t.status='succeeded' AND NOT t.output_expired AND NOT EXISTS(SELECT 1 FROM expected e WHERE e.task_id=t.id))
)`;
const snapshotHealth = `WITH issues AS (
  SELECT s.id,s.name,s.created_at AS "createdAt",
    count(*) FILTER(WHERE i.archive_status='failed')::int AS failed,
    count(*) FILTER(WHERE i.archive_status='missing')::int AS missing,
    count(*) FILTER(WHERE i.archive_status='pending')::int AS pending
  FROM selection_snapshots s JOIN selection_snapshot_items i ON i.snapshot_id=s.id
  WHERE s.workspace_id=$1 AND s.created_by=$2 AND i.archive_status<>'ready'
  GROUP BY s.id
)`;
const params = (workspaceId: string, userId: string) => [workspaceId,userId,outboxTopics.resourceCenter,outboxEventTypes.resourceGenerationIndexRequested];
async function readOnly<T>(callback: (client: PoolClient) => Promise<T>) {
  return withTransaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return callback(client);
  });
}

export function registerResourceHealthRoutes(app: FastifyInstance) {
  app.get('/api/v1/resource-center/health', async request => {
    const user = await workspaceUser(request);
    return ok(request, await readOnly(async client => {
      const generation = (await client.query(generationHealth + ` SELECT count(*)::int AS tasks,
        COALESCE(sum("missingSources"),0)::int AS "missingSources",
        count(*) FILTER(WHERE "recoveryExhausted")::int AS "exhaustedTasks",
        count(*) FILTER(WHERE "outputMissing")::int AS "missingOutputTasks" FROM issues`,params(user.workspaceId,user.id))).rows[0];
      const snapshots = (await client.query(snapshotHealth + ` SELECT count(*)::int AS snapshots,
        COALESCE(sum(failed),0)::int AS failed,COALESCE(sum(missing),0)::int AS missing,
        COALESCE(sum(pending),0)::int AS pending FROM issues`,[user.workspaceId,user.id])).rows[0];
      return {generation,snapshots,checkedAt:new Date().toISOString()};
    }));
  });
  app.get<{Querystring:{kind:'generation'|'snapshot';after?:string;pageSize:number}}>(
    '/api/v1/resource-center/health/issues',{schema:{querystring:{type:'object',additionalProperties:false,required:['kind'],properties:{
      kind:{type:'string',enum:['generation','snapshot']},after:uuidSchema,pageSize:{type:'integer',minimum:1,maximum:50,default:20}
    }}}},async request => {
      const user=await workspaceUser(request),{kind,after,pageSize}=request.query;
      return ok(request,await readOnly(async client => {
        const generation=kind==='generation',values:unknown[]=generation?params(user.workspaceId,user.id):[user.workspaceId,user.id];
        values.push(after??null,pageSize+1);
        const result=await client.query((generation?generationHealth:snapshotHealth)+
          ' SELECT * FROM issues WHERE ($'+(values.length-1)+'::uuid IS NULL OR id>$'+(values.length-1)+'::uuid) ORDER BY id LIMIT $'+values.length,values);
        const items=result.rows.slice(0,pageSize),hasMore=result.rows.length>pageSize;
        return {items,pageInfo:{hasMore,nextCursor:hasMore?items.at(-1)!.id:null}};
      }));
    });
  app.post<{Params:{id:string}}>('/api/v1/resource-center/generation/:id/repair',{
    schema:{params:idParams,body:{type:'object',additionalProperties:false}}
  },async request => {
    const user=await workspaceUser(request,writerRoles),taskId=request.params.id;
    return ok(request,await withTransaction(async client => {
      const own=await client.query(`SELECT 1 FROM generation_tasks WHERE workspace_id=$1 AND id=$2 AND created_by=$3
        AND task_type IN ('product-video','batch-fission')`,[user.workspaceId,taskId,user.id]);
      if(!own.rowCount)throw new HttpError(404,'RESOURCE_NOT_FOUND');
      // Lock events before the task/resources, matching the existing background repair order.
      await client.query(`SELECT id FROM outbox_events WHERE workspace_id=$1 AND topic=$2 AND event_type=$3
        AND payload->>'taskId'=$4 AND status<>'published' ORDER BY id FOR UPDATE`,
      [user.workspaceId,outboxTopics.resourceCenter,outboxEventTypes.resourceGenerationIndexRequested,taskId]);
      const locked=await client.query(`SELECT 1 FROM generation_tasks WHERE workspace_id=$1 AND id=$2 AND created_by=$3
        AND task_type IN ('product-video','batch-fission') FOR UPDATE`,[user.workspaceId,taskId,user.id]);
      if(!locked.rowCount)throw new HttpError(404,'RESOURCE_NOT_FOUND');
      const issue=(await client.query(generationHealth+' SELECT "outputMissing" FROM issues WHERE id=$5',
        [...params(user.workspaceId,user.id),taskId])).rows[0];
      if(issue?.outputMissing)throw new HttpError(409,'GENERATION_OUTPUT_UNAVAILABLE','任务没有可归档成片，请在任务中心核查；修复索引不会重新生成视频');
      await archiveCompletedGeneration(client,user.workspaceId,taskId);
      await client.query(`UPDATE outbox_events SET status='published',published_at=now(),last_error=NULL
        WHERE workspace_id=$1 AND topic=$2 AND event_type=$3 AND payload->>'taskId'=$4 AND status<>'published'`,
      [user.workspaceId,outboxTopics.resourceCenter,outboxEventTypes.resourceGenerationIndexRequested,taskId]);
      await audit(client,user.workspaceId,user.id,'resource.generation.repair','generation_task',taskId,request.requestId);
      const remaining=(await client.query(generationHealth+' SELECT "missingSources" FROM issues WHERE id=$5',
        [...params(user.workspaceId,user.id),taskId])).rows[0]?.missingSources??0;
      if(remaining)throw new HttpError(409,'RESOURCE_INDEX_INCOMPLETE');
      return {taskId,repaired:true};
    }));
  });
}

