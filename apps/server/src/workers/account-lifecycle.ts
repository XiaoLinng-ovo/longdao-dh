import { randomUUID } from 'node:crypto';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { audit } from '../infrastructure/http.js';
import { decryptSecret } from '../modules/settings/secrets.js';
import { AccountNotificationError, notifyAccountLifecycle } from '../modules/auth/email-verification.js';
import { cleanAccountIdentityCopies } from '../modules/account-identity-cleanup.js';
import { ensureCleanupReviews } from '../modules/account-lifecycle-progress.js';
import { assertClosureRecoveryReady, recordClosureEvent } from '../infrastructure/account-closure-access.js';

type Job = {id:string;user_id:string;kind:string;payload:any;attempts:number;created_at:Date};

async function submitNotification(candidateId: string) {
  const token = randomUUID();
  const job = await withTransaction(async client => {
    const selected = (await client.query<Job>(
      `SELECT * FROM account_lifecycle_jobs WHERE id=$1 AND status IN ('pending','failed')
        AND notification_state IN ('pending','failed') AND attempts<5 AND available_at<=now()
        AND created_at>=now()-interval '7 days' AND payload ? 'recipient' FOR UPDATE SKIP LOCKED`, [candidateId])).rows[0];
    if (!selected) return null;
    // Commit the submission intent before making an external call. Message-ID is a lookup key, not an exactly-once guarantee.
    await client.query(
      "UPDATE account_lifecycle_jobs SET notification_state='submitting',submission_token=$2,submission_started_at=now(),attempts=attempts+1,revision=revision+1 WHERE id=$1", [selected.id,token]);
    return selected;
  });
  if (!job) return 'idle';
  let state = 'submitted';
  try {
    let recipient: string;
    try { recipient = decryptSecret(job.payload.recipient); } catch { throw new AccountNotificationError(false); }
    await notifyAccountLifecycle(recipient,job.payload.subject,job.payload.text,'<account-'+job.id+'@notifications.longdao.invalid>');
  } catch (error) {
    state = error instanceof AccountNotificationError && !error.uncertain ? 'failed' : 'unknown';
  }
  try {
    const saved = await query(
      `UPDATE account_lifecycle_jobs SET notification_state=$3,status=CASE WHEN $3='submitted' THEN 'done' ELSE 'failed' END,
        completed_at=CASE WHEN $3='submitted' THEN now() ELSE NULL END,
        payload=CASE WHEN $3='submitted' THEN '{}'::jsonb ELSE payload END,
        last_error=CASE WHEN $3='submitted' THEN NULL WHEN $3='unknown' THEN 'ACCOUNT_NOTIFICATION_UNKNOWN' ELSE 'ACCOUNT_NOTIFICATION_FAILED' END,
        available_at=now()+interval '5 minutes',revision=revision+1
        WHERE id=$1 AND submission_token=$2 AND notification_state='submitting'`,[job.id,token,state]);
    if (!saved?.rowCount) return 'failed';
  } catch {
    // A lost commit/connection must not turn into a resend. The stale submitting lease becomes unknown.
    return 'failed';
  }
  return state === 'submitted' ? 'done' : 'failed';
}

export async function sweepAccountLifecycle(limit = 10) {
  await assertClosureRecoveryReady();
  await query("UPDATE account_lifecycle_jobs SET notification_state='expired',status='failed',attempts=5,last_error='ACCOUNT_NOTIFICATION_EXPIRED',revision=revision+1 WHERE kind='notification' AND notification_state IN ('pending','failed') AND NOT (payload ? 'recipient')");
  await query(
    "UPDATE account_lifecycle_jobs SET notification_state='unknown',status='failed',last_error='ACCOUNT_NOTIFICATION_UNKNOWN',revision=revision+1 WHERE kind='notification' AND notification_state='submitting' AND submission_started_at<now()-interval '2 minutes'");
  await query(
    `UPDATE account_lifecycle_jobs SET payload=payload-'recipient',revision=revision+1,
      notification_state=CASE WHEN kind='notification' AND notification_state='submitting' THEN 'unknown' WHEN kind='notification' AND notification_state NOT IN ('submitted','unknown') THEN 'expired' ELSE notification_state END,
      status=CASE WHEN kind='notification' AND status<>'done' THEN 'failed' ELSE status END,
      attempts=CASE WHEN kind='notification' AND status<>'done' THEN 5 ELSE attempts END,
      last_error=CASE WHEN kind='notification' AND notification_state='submitting' THEN 'ACCOUNT_NOTIFICATION_UNKNOWN' WHEN kind='notification' AND notification_state NOT IN ('submitted','unknown') THEN 'ACCOUNT_NOTIFICATION_EXPIRED' ELSE last_error END
      WHERE created_at<now()-interval '7 days' AND payload ? 'recipient'`);
  await query("UPDATE account_lifecycle_jobs SET payload=payload-'resultHash'-'commandKey' WHERE kind='closure' AND status='done' AND completed_at<now()-interval '30 days' AND payload ? 'resultHash'");
  let completed=0,failed=0;
  for(let i=0;i<limit;i++) {
    const candidate=(await query<{id:string;kind:string}>(
      `SELECT id,kind FROM account_lifecycle_jobs WHERE status IN ('pending','failed') AND attempts<5 AND available_at<=now()
        AND (kind<>'notification' OR notification_state IN ('pending','failed')) ORDER BY created_at,id LIMIT 1`))?.rows[0];
    if(!candidate)break;
    if(candidate.kind==='notification') {
      const outcome=await submitNotification(candidate.id);
      if(outcome==='done')completed++;else if(outcome==='failed')failed++;
      continue;
    }
    const outcome=await withTransaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(86718672)');
      const job=(await client.query<Job>(
        "SELECT * FROM account_lifecycle_jobs WHERE id=$1 AND status IN ('pending','failed') AND attempts<5 AND available_at<=now() FOR UPDATE SKIP LOCKED",[candidate.id])).rows[0];
      if(!job) return 'idle';
      await client.query('SAVEPOINT lifecycle_step');
      try {
        if(job.kind==='access_cleanup') {
          await client.query(
            `UPDATE generation_tasks SET status='cancelled',error_code=$2,error_message='账号访问权限已撤销，未开始的任务已取消',
              updated_at=now() WHERE created_by=$1 AND status='queued' AND id=ANY($3::uuid[])`,[job.user_id,job.payload.reason,job.payload.taskIds??[]]);
        } else {
          const user=(await client.query<{lifecycle_status:string}>('SELECT lifecycle_status FROM users WHERE id=$1 FOR UPDATE',[job.user_id])).rows[0];
          if(!user || !['closure_pending','closed'].includes(user.lifecycle_status))throw new Error('ACCOUNT_CLOSURE_STATE_INVALID');
          await ensureCleanupReviews(client,job.user_id);
          const checkpoints=(await client.query<{step:string}>('SELECT step FROM account_lifecycle_checkpoints WHERE job_id=$1',[job.id])).rows.map(row=>row.step);
          if(!checkpoints.includes('identity_closed')) {
            if(user.lifecycle_status==='closure_pending') {
              // Identity copies and primary identity stay atomic so retries still have the original email.
              await cleanAccountIdentityCopies(client,job.user_id);
              await client.query("UPDATE users SET email='closed-'||id::text||'@account.invalid',display_name='已注销用户',phone=NULL,password_hash=NULL,lifecycle_status='closed',closed_at=now(),updated_at=now() WHERE id=$1",[job.user_id]);
              await audit(client,null,job.user_id,'account.closed','user',job.user_id,job.id);
            }
            const evidence=await client.query("SELECT 1 FROM audit_logs WHERE resource_id=$1 AND resource_type='user' AND action='account.identity.cleaned' AND details->>'version'='1'",[job.user_id]);
            if(evidence.rowCount)await client.query("INSERT INTO account_lifecycle_checkpoints(job_id,step) VALUES($1,'identity_closed') ON CONFLICT DO NOTHING",[job.id]);
            else await client.query("INSERT INTO account_cleanup_reviews(user_id,scope) VALUES($1,'legacy_identity') ON CONFLICT DO NOTHING",[job.user_id]);
          }
          if(!checkpoints.includes('completion_handled')) {
            if(job.payload.recipient)await client.query(
              "INSERT INTO account_lifecycle_jobs(user_id,kind,payload) VALUES($1,'notification',$2)",
              [job.user_id,JSON.stringify({recipient:job.payload.recipient,subject:'账号注销已完成',text:'你的账号已关闭。在线可自动清理的身份信息与人工核验分别跟踪；企业共享资源、账务及必要历史记录按独立策略保留，历史日志、备份和第三方记录不代表已全部删除。'})]);
            await client.query("INSERT INTO account_lifecycle_checkpoints(job_id,step) VALUES($1,'completion_handled') ON CONFLICT DO NOTHING",[job.id]);
          }
        }
        const payload=job.kind==='closure'?{resultHash:job.payload.resultHash,commandKey:job.payload.commandKey}:job.payload;
        await client.query("UPDATE account_lifecycle_jobs SET status='done',attempts=attempts+1,completed_at=now(),payload=$2,last_error=NULL,revision=revision+1 WHERE id=$1",[job.id,JSON.stringify(payload)]);
        if(job.kind==='closure') await recordClosureEvent(client,job.user_id,job.id,'closed');
        return 'done';
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT lifecycle_step');
        await client.query("UPDATE account_lifecycle_jobs SET status='failed',attempts=attempts+1,last_error='ACCOUNT_CLEANUP_FAILED',available_at=now()+interval '5 minutes',revision=revision+1 WHERE id=$1",[job.id]);
        return 'failed';
      }
    });
    if(outcome==='done')completed++;else if(outcome==='failed')failed++;
  }
  return {completed,failed};
}
