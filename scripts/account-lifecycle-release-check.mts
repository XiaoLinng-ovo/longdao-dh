import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { getPlatformSmtpStatus } from '../apps/server/src/modules/settings/smtp.js';
import { getEmailVerificationKeyStatus } from '../apps/server/src/modules/auth/email-verification-keys.js';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.js';
import { inspectClosureRecovery } from '../apps/server/src/infrastructure/account-closure-access.js';

export async function inspectAccountLifecycleMail() {
  const smtp = await getPlatformSmtpStatus();
  const verificationKey = getEmailVerificationKeyStatus();
  const blockers: string[] = [];
  if (!smtp.configuration.complete) blockers.push(...smtp.configuration.issues);
  if (!smtp.checks.available) blockers.push('SMTP_DIAGNOSTICS_MIGRATION_REQUIRED');
  if (!verificationKey.productionReady) blockers.push('EMAIL_VERIFICATION_DEDICATED_SECRET_REQUIRED');
  return {
    status: blockers.length ? 'blocked' : 'configuration-check-passed', blockers,
    smtp: { source: smtp.source, configuration: smtp.configuration, checks: smtp.checks },
    verificationKey,
    connectionTestPerformed: false, deliveryTestPerformed: false,
  };
}

export async function inspectAccountLifecycle(pool:pg.Pool) {
  const client=await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='15s'");
    const ready=(await client.query(
      "SELECT to_regclass('commerce.account_lifecycle_jobs') IS NOT NULL AND to_regclass('commerce.account_governance_cases') IS NOT NULL AND to_regclass('commerce.account_lifecycle_commands') IS NOT NULL AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='commerce' AND table_name='users' AND column_name='lifecycle_status') AS ready")).rows[0].ready;
    if(!ready){await client.query('COMMIT');return{status:'blocked',blockers:['ACCOUNT_LIFECYCLE_MIGRATION_REQUIRED'],counts:{}};}
    const progressReady=(await client.query("SELECT to_regclass('commerce.account_cleanup_reviews') IS NOT NULL AND to_regclass('commerce.account_lifecycle_checkpoints') IS NOT NULL AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='commerce' AND table_name='account_lifecycle_jobs' AND column_name='notification_state') AS ready")).rows[0].ready;
    if(!progressReady){await client.query('COMMIT');return{status:'blocked',blockers:['ACCOUNT_LIFECYCLE_PROGRESS_MIGRATION_REQUIRED'],counts:{}};}
    const counts=(await client.query(
      `SELECT
        (SELECT count(*)::int FROM platform_administrators a JOIN users u ON u.id=a.user_id LEFT JOIN user_access_policies p ON p.user_id=u.id WHERE u.lifecycle_status='active' AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)) AS "effectivePlatformAdmins",
        (SELECT count(*)::int FROM users WHERE lifecycle_status='closed' AND (password_hash IS NOT NULL OR phone IS NOT NULL OR email<>'closed-'||id::text||'@account.invalid' OR display_name<>'已注销用户')) AS "incompleteClosedProfiles",
        (SELECT count(*)::int FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.lifecycle_status<>'active' AND s.revoked_at IS NULL AND s.expires_at>now()) AS "liveClosedSessions",
        (SELECT count(*)::int FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.lifecycle_status<>'active' AND m.status<>'removed') AS "liveClosedMemberships",
        (SELECT count(*)::int FROM account_lifecycle_jobs WHERE status='failed') AS "failedJobs",
        (SELECT count(*)::int FROM account_lifecycle_jobs WHERE status='pending' AND available_at<now()-interval '10 minutes') AS "overdueJobs",
        (SELECT count(*)::int FROM account_governance_cases WHERE status='open') AS "openCases",
        (SELECT count(*)::int FROM account_cleanup_reviews WHERE status='pending') AS "manualCleanupPending",
        (SELECT count(*)::int FROM account_lifecycle_jobs WHERE kind='notification' AND notification_state='unknown') AS "uncertainNotifications",
        (SELECT count(*)::int FROM account_lifecycle_jobs WHERE kind='notification' AND notification_state='submitting' AND submission_started_at<now()-interval '2 minutes') AS "staleNotificationSubmissions",
        (SELECT count(*)::int FROM account_lifecycle_jobs WHERE created_at<now()-interval '7 days' AND payload ? 'recipient') AS "expiredRecipients",
        (SELECT count(*)::int FROM users u WHERE u.lifecycle_status='closed' AND NOT EXISTS(SELECT 1 FROM audit_logs a WHERE a.resource_type='user' AND a.resource_id=u.id AND a.action='account.identity.cleaned' AND a.details->>'version'='1')) AS "closedIdentityCleanupMissing",
        (SELECT count(*)::int FROM registration_email_verification_codes c JOIN users u ON u.id=c.subject_user_id WHERE u.lifecycle_status='closed') AS "closedVerificationCopies",
        (SELECT count(*)::int FROM idempotency_records r JOIN users u ON u.id=r.user_id WHERE u.lifecycle_status='closed') AS "closedResponseCopies",
        (SELECT count(*)::int FROM enterprise_invitations i JOIN users u ON u.id=i.accepted_by WHERE u.lifecycle_status='closed' AND (i.email IS NOT NULL OR i.token_secret IS NOT NULL OR i.revoked_at IS NULL)) AS "closedInvitationCopies",
        task_failure_safe_text('verificationCode=preflight-fixture') NOT LIKE '%preflight-fixture%' AS "identityLogRedactionReady",
        EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='generation_task_account_lifecycle' AND tgrelid='commerce.generation_tasks'::regclass AND tgenabled<>'D') AS "taskGuardEnabled"`)).rows[0];
    const blockers:string[]=[];
    if(!counts.effectivePlatformAdmins)blockers.push('NO_EFFECTIVE_PLATFORM_ADMIN');
    if(!counts.taskGuardEnabled)blockers.push('TASK_LIFECYCLE_GUARD_REQUIRED');
    if(!counts.identityLogRedactionReady)blockers.push('ACCOUNT_IDENTITY_LOG_REDACTION_MIGRATION_REQUIRED');
    for(const key of ['incompleteClosedProfiles','liveClosedSessions','liveClosedMemberships','overdueJobs','expiredRecipients','closedIdentityCleanupMissing','closedVerificationCopies','closedResponseCopies','closedInvitationCopies'])if(counts[key])blockers.push(key);
    await client.query('COMMIT');
    return{status:blockers.length?'blocked':'database-check-passed',blockers,counts};
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  let pool:pg.Pool|undefined;
  try {
    if(process.argv.length>2)throw Error('NO_ARGUMENTS_SUPPORTED');
    if(!process.env.DATABASE_URL)throw Error('DATABASE_URL_REQUIRED');
    pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:8000,options:'-c search_path=commerce,public',...(process.env.DATABASE_SSL==='true'?{ssl:{rejectUnauthorized:true}}:{})});
    const database=await inspectAccountLifecycle(pool);
    const mail=await inspectAccountLifecycleMail();
    const recovery=await inspectClosureRecovery();
    const blockers=[...database.blockers,...mail.blockers,...recovery.blockers];
    console.log(JSON.stringify({checkedAt:new Date().toISOString(),...database,status:blockers.length?'blocked':'configuration-check-passed',blockers,mail,recovery,flags:{closureEnabled:process.env.ACCOUNT_CLOSURE_ENABLED==='true',workerEnabled:process.env.ACCOUNT_LIFECYCLE_WORKER_ENABLED!=='false',smtpConfigured:mail.smtp.configuration.complete,dedicatedVerificationSecretConfigured:mail.verificationKey.dedicatedConfigured},productionRuntimeVerified:false,backupRestoreVerified:false,releaseAuthorized:false,deploymentPerformed:false},null,2));
    process.exitCode=blockers.length?2:0;
  }catch{console.error('ACCOUNT_LIFECYCLE_PREFLIGHT_FAILED: read-only inspection failed; no migration or deployment performed.');process.exitCode=1;}finally{await pool?.end();await closeDatabase();}
}
