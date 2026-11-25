import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxEventTypes, outboxTopics } from '../infrastructure/outbox/events.js';
import { archiveCompletedGeneration } from './resource-center-service.js';

/** A projection failure must not discard a successfully rendered, potentially paid video. */
export async function archiveGenerationOrDefer(client:PoolClient,workspaceId:string,taskId:string) {
  await client.query('SAVEPOINT resource_generation_archive');
  try {
    const ids=await archiveCompletedGeneration(client,workspaceId,taskId);
    await client.query('RELEASE SAVEPOINT resource_generation_archive');
    return {pending:false,ids};
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT resource_generation_archive');
    await client.query('RELEASE SAVEPOINT resource_generation_archive');
    await insertOutboxEvent(client,{workspaceId,topic:outboxTopics.resourceCenter,
      eventType:outboxEventTypes.resourceGenerationIndexRequested,idempotencyKey:'generation-index:'+taskId,payload:{taskId}});
    return {pending:true,ids:[] as string[]};
  }
}

export async function repairResourceGenerationEvent(workspaceId:string,eventId:string) {
  return withTransaction(async client=>{
    const found=await client.query<{payload:{taskId?:unknown};status:string;attempts:number;due:boolean}>(
      `SELECT payload,status,attempts,available_at<=now() AS due FROM outbox_events WHERE workspace_id=$1 AND id=$2
       AND topic=$3 AND event_type=$4 FOR UPDATE`,
      [workspaceId,eventId,outboxTopics.resourceCenter,outboxEventTypes.resourceGenerationIndexRequested]);
    const event=found.rows[0];
    if(!event || event.status==='published') return 'skipped' as const;
    if(event.status==='dead') return 'dead' as const;
    if(!event.due) return 'deferred' as const;
    await client.query('SAVEPOINT resource_generation_repair');
    try {
      const taskId=event.payload.taskId;
      if(typeof taskId!=='string' || !/^[0-9a-f-]{36}$/i.test(taskId)) throw Error('INVALID_ARCHIVE_TASK');
      await archiveCompletedGeneration(client,workspaceId,taskId);
      await client.query('RELEASE SAVEPOINT resource_generation_repair');
      await client.query("UPDATE outbox_events SET status='published',published_at=now(),last_error=NULL WHERE workspace_id=$1 AND id=$2",[workspaceId,eventId]);
      return 'repaired' as const;
    } catch(error) {
      await client.query('ROLLBACK TO SAVEPOINT resource_generation_repair');
      await client.query('RELEASE SAVEPOINT resource_generation_repair');
      const code=typeof error==='object' && error!==null && 'code' in error ? String(error.code) : 'INDEX_ERROR';
      await client.query(
        `UPDATE outbox_events SET status=CASE WHEN attempts+1>=5 THEN 'dead' ELSE 'failed' END,
         attempts=attempts+1,last_error=$3,available_at=now()+interval '30 seconds' WHERE workspace_id=$1 AND id=$2`,
        [workspaceId,eventId,'RESOURCE_INDEX_FAILED:'+code.slice(0,40)]);
      return event.attempts+1>=5 ? 'dead' as const : 'failed' as const;
    }
  });
}

/** Works without Redis as well; only retries the resource index, never a generation task. */
export async function retryResourceGenerationIndexes(limit=20) {
  const events=await query<{id:string;workspaceId:string}>(
    `SELECT id,workspace_id AS "workspaceId" FROM outbox_events WHERE topic=$1 AND event_type=$2
     AND status IN ('pending','failed') AND attempts<5 AND available_at<=now() ORDER BY available_at,id LIMIT $3`,
    [outboxTopics.resourceCenter,outboxEventTypes.resourceGenerationIndexRequested,limit]);
  let repaired=0;
  for(const event of events?.rows ?? []) {
    if(await repairResourceGenerationEvent(event.workspaceId,event.id)==='repaired') repaired++;
  }
  return {scanned:events?.rows.length ?? 0,repaired};
}
