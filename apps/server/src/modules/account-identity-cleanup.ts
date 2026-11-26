import type { PoolClient } from 'pg';
import { sanitizeFailureRecord, type TaskFailureRecord } from '../infrastructure/task-failure-record.js';

type JsonObject = Record<string, unknown>;
const identityFields = ['email', 'displayName', 'display_name', 'phone', 'userEmail', 'userDisplayName', 'userPhone'];
const object = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);

// Only known identity slots are removed. Business text, evidence and arbitrary JSON are not traversed.
export function cleanAuditIdentity(details: JsonObject, userId: string, isActor: boolean, isSubject: boolean) {
  if (!object(details)) return details;
  const result = { ...details };
  if (isActor) for (const key of ['actorEmail', 'actorName', 'actorDisplayName', 'actorPhone']) delete result[key];
  if (isSubject) {
    for (const key of identityFields) delete result[key];
    for (const slot of ['before', 'after']) if (object(result[slot])) {
      const snapshot = { ...result[slot] };
      for (const key of identityFields) delete snapshot[key];
      result[slot] = snapshot;
    }
  }
  for (const slot of ['actor', 'user', 'target']) {
    const value = result[slot];
    if (!object(value) || (value.id !== userId && value.userId !== userId)) continue;
    const snapshot = { ...value };
    for (const key of identityFields) delete snapshot[key];
    result[slot] = snapshot;
  }
  return result;
}

export async function cleanAccountIdentityCopies(client: PoolClient, userId: string, options: { uuidOnly?: boolean } = {}) {
  const user = (await client.query<{ email: string; lifecycle_status: string }>(
    'SELECT email,lifecycle_status FROM users WHERE id=$1 FOR UPDATE', [userId])).rows[0];
  if (user?.lifecycle_status !== 'closure_pending' && !(options.uuidOnly && user?.lifecycle_status === 'closed')) throw new Error('ACCOUNT_CLEANUP_NOT_PENDING');
  // Restored anonymized accounts no longer have their original email. Never guess it or match a new account by email.
  const originalEmail = options.uuidOnly ? null : user.email;
  const counts: Record<string, number> = {};
  const codes = await client.query(
    'DELETE FROM registration_email_verification_codes WHERE subject_user_id=$1 OR (subject_user_id IS NULL AND (lower(email)=lower($2) OR lower(source_email)=lower($2)))',
    [userId, originalEmail]);
  counts.verificationCodes = codes.rowCount ?? 0;
  const invitations = await client.query<{ id: string }>(
    `UPDATE enterprise_invitations SET email=NULL,token_secret=NULL,revoked_at=COALESCE(revoked_at,now()),
       token_hash=encode(gen_random_bytes(32),'hex')
     WHERE accepted_by=$1 OR (lower(email)=lower($2) AND (accepted_by IS NULL OR accepted_by=$1)) RETURNING id`,
    [userId, originalEmail]);
  counts.enterpriseInvitations = invitations.rowCount ?? 0;
  const billingInvitations = await client.query<{ id: string }>(
    `UPDATE billing_invitations SET email='closed-'||id::text||'@account.invalid',
       expires_at=LEAST(expires_at,now()),token_hash=encode(gen_random_bytes(32),'hex')
     WHERE lower(email)=lower($1) RETURNING id`, [originalEmail]);
  counts.billingInvitations = billingInvitations.rowCount ?? 0;
  counts.sessions = (await client.query('DELETE FROM sessions WHERE user_id=$1', [userId])).rowCount ?? 0;
  counts.personalResponseCaches = (await client.query('DELETE FROM idempotency_records WHERE user_id=$1', [userId])).rowCount ?? 0;
  // Retain the idempotency reservation, not a reusable invitation code or recipient snapshot.
  counts.invitationResponseCaches = (await client.query(
    `UPDATE idempotency_records SET response_status=410,response_body=$3::jsonb
     WHERE (request_path='/api/v1/enterprise/invitations' AND response_body#>>'{data,id}'=ANY($1::text[]))
        OR (request_path='/api/v1/platform-billing/invitations' AND response_body#>>'{data,id}'=ANY($2::text[]))`,
    [invitations.rows.map(row => row.id), billingInvitations.rows.map(row => row.id),
      JSON.stringify({ data: null, error: { code: 'INVITATION_INVALID', message: '邀请已失效，请重新创建邀请' } })])).rowCount ?? 0;

  const audits = await client.query<{ id: string; details: JsonObject; is_actor: boolean; is_subject: boolean }>(
    `SELECT id,details,actor_user_id=$1 AS is_actor,(resource_type='user' AND resource_id=$1) AS is_subject
     FROM audit_logs WHERE actor_user_id=$1 OR (resource_type='user' AND resource_id=$1)
       OR details#>>'{actor,id}'=$1::text OR details#>>'{actor,userId}'=$1::text
       OR details#>>'{user,id}'=$1::text OR details#>>'{user,userId}'=$1::text
       OR details#>>'{target,id}'=$1::text OR details#>>'{target,userId}'=$1::text FOR UPDATE`, [userId]);
  counts.auditSnapshots = 0;
  for (const row of audits.rows) {
    const cleaned = cleanAuditIdentity(row.details, userId, row.is_actor, row.is_subject);
    if (JSON.stringify(cleaned) === JSON.stringify(row.details)) continue;
    await client.query('UPDATE audit_logs SET details=$2::jsonb WHERE id=$1', [row.id, JSON.stringify(cleaned)]);
    counts.auditSnapshots++;
  }
  const failures = await client.query<TaskFailureRecord>(
    `SELECT l.id,l.occurred_at::text AS "occurredAt",l.source,l.task_id AS "taskId",l.workspace_id AS "workspaceId",
       l.error_code AS "errorCode",l.error_message AS "errorMessage",l.details
     FROM task_failure_logs l JOIN generation_tasks t ON t.id::text=l.task_id
     WHERE t.created_by=$1 AND (l.workspace_id=t.workspace_id OR l.workspace_id IS NULL) FOR UPDATE OF l`, [userId]);
  counts.failureDiagnostics = 0;
  for (const row of failures.rows) {
    const cleaned = sanitizeFailureRecord(row);
    if (JSON.stringify(cleaned) === JSON.stringify(row)) continue;
    await client.query(
      'UPDATE task_failure_logs SET source=$2,task_id=$3,error_code=$4,error_message=$5,details=$6::jsonb WHERE id=$1',
      [row.id, cleaned.source, cleaned.taskId, cleaned.errorCode, cleaned.errorMessage, JSON.stringify(cleaned.details)]);
    counts.failureDiagnostics++;
  }
  if (!options.uuidOnly || Object.values(counts).some(count => count > 0)) await client.query(
    `INSERT INTO audit_logs(actor_user_id,action,resource_type,resource_id,request_id,result,details)
     VALUES($1,$4,'user',$1,$2,'success',$3::jsonb)`,
    [userId, 'identity-cleanup:' + userId, JSON.stringify({ version: 1, counts }), options.uuidOnly ? 'account.identity.uuid_reconciled' : 'account.identity.cleaned']);
  return counts;
}
