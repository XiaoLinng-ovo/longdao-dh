import { randomUUID } from 'node:crypto';
import { withTransaction } from '../infrastructure/postgres.js';
import { appendClosureEvent, ledgerFailure, readClosureLedger } from '../infrastructure/account-closure-ledger.js';
import { saveLedgerAnchor, validateLedgerAnchor } from '../infrastructure/account-closure-access.js';
import { cleanAccountIdentityCopies } from './account-identity-cleanup.js';
import { ensureCleanupReviews } from './account-lifecycle-progress.js';

export function assertRecoveryMaintenanceMode() {
  if (process.env.ACCOUNT_CLOSURE_ENABLED !== 'false' || process.env.ACCOUNT_LIFECYCLE_WORKER_ENABLED !== 'false'
    || process.env.ENABLE_WORKERS !== 'false' || process.env.ENABLE_VIDEO_DOWNLOADS !== 'false') {
    throw new Error('ACCOUNT_RECOVERY_MAINTENANCE_MODE_REQUIRED');
  }
}

// Offline maintenance only: never call the ordinary sweep, mailer, queue or provider here.
export async function replayAccountClosures(expectedLedgerId: string) {
  assertRecoveryMaintenanceMode();
  return withTransaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(86718672)');
    let ledger = await readClosureLedger();
    if (!ledger || ledger.id !== expectedLedgerId) ledgerFailure();
    await validateLedgerAnchor(ledger, client, true);
    // Include legacy pending/closed accounts before accepting the new release; never infer cleanup evidence.
    const legacy = (await client.query<{id:string;lifecycle_status:string}>("SELECT id,lifecycle_status FROM users WHERE lifecycle_status<>'active' ORDER BY id FOR UPDATE")).rows;
    for (const user of legacy) {
      if (ledger.events.some(event => event.userId === user.id)) continue;
      let job = (await client.query<{id:string}>("SELECT id FROM account_lifecycle_jobs WHERE user_id=$1 AND kind='closure' ORDER BY created_at,id LIMIT 1", [user.id])).rows[0];
      if (!job) job = (await client.query<{id:string}>("INSERT INTO account_lifecycle_jobs(user_id,kind) VALUES($1,'closure') RETURNING id", [user.id])).rows[0];
      ledger = (await appendClosureEvent(user.id, job.id, user.lifecycle_status === 'closed' ? 'closed' : 'requested'))!;
    }
    let replayed = 0, missing = 0;
    const users = new Map(ledger.events.map(event => [event.userId, event]));
    for (const [userId, event] of users) {
      const user = (await client.query<{lifecycle_status:string;email:string}>("SELECT lifecycle_status,email FROM users WHERE id=$1 FOR UPDATE", [userId])).rows[0];
      if (!user) { missing++; continue; }
      // An older backup may restore sole enterprise/platform responsibilities. Revoke access, open a takeover case.
      await client.query(`INSERT INTO account_governance_cases(user_id,workspace_id,kind,reason)
        SELECT user_id,workspace_id,'enterprise_takeover','备份恢复后重新应用注销，企业职责需人工核验'
        FROM memberships WHERE user_id=$1 AND role='tenant_admin' AND status<>'removed' ON CONFLICT DO NOTHING`, [userId]);
      if ((await client.query('DELETE FROM platform_administrators WHERE user_id=$1 RETURNING user_id', [userId])).rowCount) {
        await client.query("INSERT INTO account_governance_cases(user_id,kind,reason) VALUES($1,'closure_review','备份恢复后已撤销已注销账号的平台身份，请由有效管理员接管') ON CONFLICT DO NOTHING", [userId]);
      }
      await client.query("UPDATE memberships SET status='removed' WHERE user_id=$1 AND status<>'removed'", [userId]);
      await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [userId]);
      await ensureCleanupReviews(client, userId);
      if (user.lifecycle_status !== 'closed' || user.email !== 'closed-'+userId+'@account.invalid') {
        await client.query("UPDATE users SET lifecycle_status='closure_pending',closure_requested_at=COALESCE(closure_requested_at,$2::timestamptz) WHERE id=$1", [userId, event.at]);
        await cleanAccountIdentityCopies(client, userId);
        await client.query("UPDATE users SET email='closed-'||id::text||'@account.invalid',display_name='已注销用户',phone=NULL,password_hash=NULL,lifecycle_status='closed',closed_at=now(),updated_at=now() WHERE id=$1", [userId]);
        replayed++;
      } else await cleanAccountIdentityCopies(client, userId, { uuidOnly: true });
      await client.query("UPDATE users SET display_name='已注销用户',phone=NULL,password_hash=NULL,updated_at=now() WHERE id=$1 AND (display_name<>'已注销用户' OR phone IS NOT NULL OR password_hash IS NOT NULL)", [userId]);
      const evidence = (await client.query("SELECT 1 FROM audit_logs WHERE action='account.identity.cleaned' AND resource_type='user' AND resource_id=$1 AND details->>'version'='1'", [userId])).rowCount;
      if (!evidence) await client.query("INSERT INTO account_cleanup_reviews(user_id,scope) VALUES($1,'legacy_identity') ON CONFLICT DO NOTHING", [userId]);
      // Reconstruct no result credential/address. Keep a surviving original receipt but never invent one from UUIDs.
      await client.query("INSERT INTO account_lifecycle_jobs(id,user_id,kind) VALUES($1,$2,'closure') ON CONFLICT(id) DO NOTHING", [event.jobId,userId]);
      const collision = (await client.query("SELECT 1 FROM account_lifecycle_jobs WHERE id=$1 AND user_id=$2 AND kind='closure'", [event.jobId,userId])).rowCount;
      if (!collision) ledgerFailure();
      await client.query(`UPDATE account_lifecycle_jobs SET status='done',completed_at=COALESCE(completed_at,now()),
        payload=payload-'recipient',last_error=NULL,revision=revision+1 WHERE user_id=$1 AND kind='closure' AND (status<>'done' OR payload ? 'recipient')`, [userId]);
      if (evidence) await client.query("INSERT INTO account_lifecycle_checkpoints(job_id,step) VALUES($1,'identity_closed') ON CONFLICT DO NOTHING", [event.jobId]);
      await client.query("INSERT INTO account_lifecycle_checkpoints(job_id,step) VALUES($1,'completion_handled') ON CONFLICT DO NOTHING", [event.jobId]);
      await client.query(`INSERT INTO audit_logs(action,resource_type,resource_id,request_id,result,details)
        SELECT 'account.restore.replayed','user',$1,$2,'success','{"version":1,"notificationsSuppressed":true}'::jsonb
        WHERE NOT EXISTS(SELECT 1 FROM audit_logs WHERE action='account.restore.replayed' AND resource_id=$1)`, [userId,'restore:'+randomUUID()]);
      if (!ledger.events.some(item => item.userId === userId && item.kind === 'closed')) ledger = (await appendClosureEvent(userId,event.jobId,'closed'))!;
    }
    // Restore is not permission to replay mail or paid tasks for ANY account.
    const notifications = await client.query(`UPDATE account_lifecycle_jobs SET status='failed',notification_state='unknown',attempts=5,
      last_error='ACCOUNT_NOTIFICATION_RESTORE_REVIEW',revision=revision+1
      WHERE kind='notification' AND status<>'done' AND notification_state IN ('pending','failed','submitting')`);
    await client.query("UPDATE account_lifecycle_jobs SET payload=payload-'recipient',revision=revision+1 WHERE created_at<now()-interval '7 days' AND payload ? 'recipient'");
    const quarantined = await client.query(`INSERT INTO account_restore_quarantined_tasks(task_id)
      SELECT id FROM generation_tasks WHERE status IN ('queued','running') ON CONFLICT DO NOTHING`);
    await saveLedgerAnchor(client, ledger);
    return { replayed, missing, notificationsHeld: notifications.rowCount ?? 0, tasksQuarantined: quarantined.rowCount ?? 0,
      ledgerId: ledger.id, sequence: ledger.events.length, mailSent: false, generationSubmitted: false };
  });
}
