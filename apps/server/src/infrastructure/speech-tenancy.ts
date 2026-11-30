import { setTimeout as sleep } from 'node:timers/promises';
import { query, withTransaction } from './postgres.js';
import { HttpError } from './http.js';
import { assertCurrentTaskAccess } from './task-access-context.js';
import type {PoolClient} from 'pg';

async function expireSpeechLeases(client:PoolClient){
  await client.query("UPDATE enterprise_speech_jobs SET status=CASE WHEN status='running' THEN 'unknown-execution' ELSE 'failed' END,finished_at=CASE WHEN status='queued' THEN now() ELSE NULL END WHERE status IN ('queued','running') AND lease_until<now()");
}

export type SpeechOperation='asr'|'ocr'|'tts';
export async function settleSpeechRequest(workspaceId:string,operation:SpeechOperation,requestKey:string,success:boolean){
  if(!/^[a-f0-9]{64}$/.test(requestKey))throw new HttpError(400,'SPEECH_REQUEST_KEY_INVALID');
  await withTransaction(async client=>{
    // A verified query, unlike a lease sweep, can settle an expired running row.
    await client.query("UPDATE enterprise_speech_jobs SET status='unknown-execution',finished_at=NULL WHERE workspace_id=$1 AND operation=$2 AND request_key=$3 AND status='running'",[workspaceId,operation,requestKey]);
    await client.query("UPDATE enterprise_speech_jobs SET status=$4,finished_at=now() WHERE workspace_id=$1 AND operation=$2 AND request_key=$3 AND status='unknown-execution'",[workspaceId,operation,requestKey,success?'succeeded':'failed']);
  });
}
export async function acquireSpeechSlot(workspaceId:string,operation:SpeechOperation,units:number,signal?:AbortSignal, queueTimeoutMs=15*60_000,requestKey?:string) {
  if (!Number.isFinite(queueTimeoutMs) || queueTimeoutMs <= 0 || queueTimeoutMs > 15*60_000) throw new HttpError(400,'SPEECH_QUEUE_BUDGET_INVALID');
  await assertCurrentTaskAccess();
  if(!Number.isFinite(units)||units<=0) throw new HttpError(400,'SPEECH_UNITS_INVALID');
  units=Math.ceil(units);
  const id=await withTransaction(async client=>{
    await client.query('SELECT pg_advisory_xact_lock(86718671)');
    const organization=(await client.query<{id:string}>(`SELECT o.id FROM organizations o JOIN workspaces w ON w.organization_id=o.id
      WHERE w.id=$1 AND o.status='active'`,[workspaceId])).rows[0];
    if(!organization) throw new HttpError(403,'ENTERPRISE_SUSPENDED');
    await expireSpeechLeases(client);
    await client.query('INSERT INTO enterprise_speech_policies(organization_id) VALUES($1) ON CONFLICT DO NOTHING',[organization.id]);
    const policy=(await client.query('SELECT * FROM enterprise_speech_policies WHERE organization_id=$1 FOR UPDATE',[organization.id])).rows[0];
    const usage=(await client.query(`SELECT COALESCE(sum(units),0)::int AS units,COALESCE(sum(units) FILTER(WHERE status='unknown-execution'),0)::int AS held FROM enterprise_speech_jobs WHERE organization_id=$1
      AND operation=$2 AND period=date_trunc('month',now())::date AND status IN ('queued','running','succeeded','unknown-execution')`,[organization.id,operation])).rows[0];
    const limit=operation==='asr'?policy.asr_seconds:operation==='ocr'?policy.ocr_seconds:policy.tts_characters;
    if(!policy.enabled||usage.units+units>limit) throw new HttpError(429,'SPEECH_QUOTA_EXCEEDED',usage.held>0?'企业本月语音额度不足，含执行结果待确认的占用；该部分额度尚未释放':'企业本月语音额度不足，请联系企业管理员');
    const pending=(await client.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE organization_id=$1)::int AS own
      FROM enterprise_speech_jobs WHERE status IN ('queued','running','unknown-execution')`,[organization.id])).rows[0];
    if(pending.total>=200||pending.own>=20) throw new HttpError(429,'SPEECH_QUEUE_FULL','语音任务队列已满，请稍后再试');
    return (await client.query<{id:string}>(`INSERT INTO enterprise_speech_jobs(organization_id,workspace_id,operation,units,request_key) VALUES($1,$2,$3,$4,$5) RETURNING id`,[organization.id,workspaceId,operation,Math.max(1,Math.ceil(units)),requestKey??null])).rows[0].id;
  });
  const finish=async(success:boolean,unknownExecution=false)=>{
    if(unknownExecution) {
      await query("UPDATE enterprise_speech_jobs SET status='unknown-execution',finished_at=NULL WHERE id=$1 AND status='running'",[id]);
      return;
    }
    await query(`UPDATE enterprise_speech_jobs SET status=$2,finished_at=now() WHERE id=$1 AND (status IN ('queued','running') OR ($2='succeeded' AND status='unknown-execution'))`,[id,success?'succeeded':'failed']);
  };
  try {
    const deadline=performance.now()+queueTimeoutMs;
    while(performance.now()<deadline) {
      signal?.throwIfAborted();
      await assertCurrentTaskAccess();
      const acquired=await withTransaction(async client=>{
        await client.query('SELECT pg_advisory_xact_lock(86718671)');
        const own=(await client.query(`SELECT j.status,o.status AS enterprise_status,p.enabled FROM enterprise_speech_jobs j
          JOIN organizations o ON o.id=j.organization_id JOIN enterprise_speech_policies p ON p.organization_id=j.organization_id WHERE j.id=$1`,[id])).rows[0];
        if(!own||own.status==='failed'||own.enterprise_status!=='active'||!own.enabled) throw new HttpError(403,'SPEECH_ACCESS_REVOKED');
        await expireSpeechLeases(client);
        const active=await client.query(`SELECT 1 FROM enterprise_speech_jobs WHERE status='running' LIMIT 1`);
        if(active.rowCount) return false;
        const first=(await client.query<{id:string;organizationId:string}>(`SELECT j.id,j.organization_id AS "organizationId" FROM enterprise_speech_jobs j
          JOIN enterprise_speech_policies p ON p.organization_id=j.organization_id JOIN organizations o ON o.id=j.organization_id
          WHERE j.status='queued' AND o.status='active' AND p.enabled ORDER BY p.last_served_at,j.created_at,j.id LIMIT 1`)).rows[0];
        if(first?.id!==id) return false;
        await client.query(`UPDATE enterprise_speech_jobs SET status='running',lease_until=now()+interval '20 minutes' WHERE id=$1`,[id]);
        await client.query('UPDATE enterprise_speech_policies SET last_served_at=now() WHERE organization_id=$1',[first.organizationId]);
        return true;
      });
      if(acquired) return finish;
      await sleep(500,undefined,{signal});
    }
    throw new HttpError(429,'SPEECH_QUEUE_TIMEOUT','语音等待超时，请稍后重试');
  } catch(error) {await finish(false);throw error;}
}
