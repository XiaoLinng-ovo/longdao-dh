import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { HttpError } from '../infrastructure/http.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { encryptSecret } from './settings/secrets.js';
import { assertClosureLedgerAccess, assertRestoreTaskAccess } from '../infrastructure/account-closure-access.js';

export type PolicyChange = {
  status?: 'active' | 'suspended'; canUsePlatform?: boolean; canGenerateVideo?: boolean;
  videoGenerationLimit?: number | null; videoGenerationUsed?: number;
  reason?: string; confirmTakeover?: boolean; commandKey?: string;
};

export async function lockAccountLifecycle(client: PoolClient) {
  await client.query('SELECT pg_advisory_xact_lock(86718672)');
}

// Call under the lifecycle lock before automatic recovery, never to submit provider work.
export async function canResumeAccountTask(client: PoolClient, taskId: string) {
  try { await assertRestoreTaskAccess(taskId, client); }
  catch (error) { if (error instanceof HttpError && error.statusCode === 403) return false; throw error; }
  return Boolean((await client.query(
    `SELECT 1 FROM generation_tasks g LEFT JOIN users u ON u.id=g.created_by
      LEFT JOIN user_access_policies p ON p.user_id=u.id
      WHERE g.id=$1 AND (g.created_by IS NULL OR (u.lifecycle_status='active'
        AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)
        AND EXISTS(SELECT 1 FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
          JOIN organizations o ON o.id=w.organization_id WHERE m.user_id=g.created_by
          AND m.workspace_id=g.workspace_id AND m.status='active' AND o.status='active')))`, [taskId])).rowCount);
}

export async function assertActiveAccount(client: PoolClient, userId: string, allowSuspended = false) {
  await assertClosureLedgerAccess(userId, client);
  const row = (await client.query<{id:string;email:string;lifecycle:string;status:string;allowed:boolean}>(
    `SELECT u.id,u.email,u.lifecycle_status AS lifecycle,COALESCE(p.status,'active') AS status,
      COALESCE(p.can_use_platform,true) AS allowed FROM users u LEFT JOIN user_access_policies p ON p.user_id=u.id
      WHERE u.id=$1 FOR UPDATE OF u`, [userId])).rows[0];
  if (!row) throw new HttpError(404, 'ACCOUNT_NOT_FOUND', '账号不存在');
  if (row.lifecycle !== 'active') throw new HttpError(403, 'ACCOUNT_CLOSED', '账号已注销或正在注销');
  if (!allowSuspended && (row.status !== 'active' || !row.allowed)) throw new HttpError(403, 'ACCOUNT_SUSPENDED', '账号已被停用，请联系平台管理员');
  return row;
}

export async function assertPlatformActor(client: PoolClient, userId: string) {
  await assertActiveAccount(client, userId);
  if (!(await client.query('SELECT 1 FROM platform_administrators WHERE user_id=$1', [userId])).rowCount) {
    throw new HttpError(403, 'PLATFORM_ADMIN_REQUIRED', '当前账号已无平台管理权限');
  }
}

export async function lifecycleJob(client: PoolClient, userId: string, kind: string, payload: unknown) {
  if(kind==='access_cleanup') {
    const details=payload as {workspaceId?:string};
    const tasks=await client.query<{id:string}>("SELECT id FROM generation_tasks WHERE created_by=$1 AND status='queued' AND ($2::uuid IS NULL OR workspace_id=$2)",[userId,details.workspaceId??null]);
    payload={...details,...payload as object,taskIds:tasks.rows.map(item=>item.id)};
  }
  return (await client.query<{id:string}>(
    'INSERT INTO account_lifecycle_jobs(user_id,kind,payload) VALUES($1,$2,$3) RETURNING id',
    [userId,kind,JSON.stringify(payload)])).rows[0].id;
}

export async function governanceCase(client: PoolClient, userId: string, workspaceId: string | null, kind: string, reason: string) {
  const inserted = await client.query<{id:string}>(
    `INSERT INTO account_governance_cases(user_id,workspace_id,kind,reason) VALUES($1,$2,$3,$4)
      ON CONFLICT DO NOTHING RETURNING id`, [userId,workspaceId,kind,reason]);
  return inserted.rows[0]?.id ?? (await client.query<{id:string}>(
    `SELECT id FROM account_governance_cases WHERE user_id=$1 AND workspace_id IS NOT DISTINCT FROM $2::uuid
      AND kind=$3 AND status='open'`, [userId,workspaceId,kind])).rows[0].id;
}

export async function otherEnterpriseAdmins(client: PoolClient, workspaceId: string, userId: string) {
  return Boolean((await client.query(
    `SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN user_access_policies p ON p.user_id=u.id
      WHERE m.workspace_id=$1 AND m.user_id<>$2 AND m.role='tenant_admin' AND m.status='active'
      AND u.lifecycle_status='active' AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`,
    [workspaceId,userId])).rowCount);
}

export async function closurePreview(client: PoolClient, userId: string) {
  const blockers: Array<{code:string;message:string;workspaceId?:string}> = [];
  if ((await client.query('SELECT 1 FROM platform_administrators WHERE user_id=$1', [userId])).rowCount) {
    blockers.push({code:'PLATFORM_HANDOVER_REQUIRED',message:'请先由其他有效平台管理员完成平台职责交接'});
  }
  const scopes = await client.query<{workspaceId:string;name:string;role:string}>(
    `SELECT m.workspace_id AS "workspaceId",o.name,m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
      JOIN organizations o ON o.id=w.organization_id WHERE m.user_id=$1 AND m.status<>'removed'`, [userId]);
  for (const scope of scopes.rows) {
    if (scope.role === 'tenant_admin' && !await otherEnterpriseAdmins(client,scope.workspaceId,userId)) {
      blockers.push({code:'LAST_ENTERPRISE_ADMIN',message:'请先交接企业管理员：'+scope.name,workspaceId:scope.workspaceId});
    }
  }
  if ((await client.query('SELECT 1 FROM billing_accounts WHERE owner_user_id=$1', [userId])).rowCount) {
    blockers.push({code:'BILLING_OWNER_HANDOVER_REQUIRED',message:'请先交接企业订阅负责人'});
  }
  const tasks = (await client.query<{queued:number;running:number}>(
    `SELECT count(*) FILTER(WHERE status='queued')::int AS queued,count(*) FILTER(WHERE status='running')::int AS running
      FROM generation_tasks WHERE created_by=$1`, [userId])).rows[0];
  return {blockers,tasks,canClose:blockers.length===0,enabled:process.env.ACCOUNT_CLOSURE_ENABLED==='true'};
}

export async function changeAccountPolicy(actorId: string, userId: string, body: PolicyChange, requestId: string) {
  const fingerprint = createHash('sha256').update(JSON.stringify([userId,body])).digest('hex');
  try {return await withTransaction(async client => {
    await lockAccountLifecycle(client);
    await assertPlatformActor(client,actorId);
    if (body.commandKey) {
      const previous = (await client.query<{fingerprint:string;result:{user_id:string}}>(
        'SELECT fingerprint,result FROM account_lifecycle_commands WHERE actor_id=$1 AND command_key=$2', [actorId,body.commandKey])).rows[0];
      if (previous) {
        if (previous.fingerprint!==fingerprint) throw new HttpError(409,'IDEMPOTENCY_KEY_REUSE','该操作编号已用于其他请求');
        return previous.result;
      }
    }
    const target = await assertActiveAccount(client,userId,true);
    await client.query('INSERT INTO user_access_policies(user_id) VALUES($1) ON CONFLICT DO NOTHING', [userId]);
    const previous = (await client.query<{status:string;can_use_platform:boolean}>('SELECT status,can_use_platform FROM user_access_policies WHERE user_id=$1 FOR UPDATE',[userId])).rows[0];
    const disabling = body.status==='suspended' || body.canUsePlatform===false;
    const accessChanged = (body.status!==undefined && body.status!==previous.status) || (body.canUsePlatform!==undefined && body.canUsePlatform!==previous.can_use_platform);
    if (disabling && actorId===userId) throw new HttpError(400,'ADMIN_SELF_DISABLE_DENIED','不能停用当前管理员账号');
    if ((accessChanged||disabling) && !body.reason?.trim()) throw new HttpError(400,'ACCOUNT_REASON_REQUIRED','请填写停用或恢复原因');
    if (disabling) {
      const platform = (await client.query('SELECT 1 FROM platform_administrators WHERE user_id=$1',[userId])).rowCount;
      if (platform && !(await client.query(
        `SELECT 1 FROM platform_administrators a JOIN users u ON u.id=a.user_id LEFT JOIN user_access_policies p ON p.user_id=a.user_id
          WHERE a.user_id<>$1 AND u.lifecycle_status='active' AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`,[userId])).rowCount) {
        throw new HttpError(409,'LAST_PLATFORM_ADMIN','不能停用最后一名有效平台管理员');
      }
      const scopes = await client.query<{workspaceId:string}>(
        `SELECT workspace_id AS "workspaceId" FROM memberships WHERE user_id=$1 AND role='tenant_admin' AND status='active'`,[userId]);
      for (const scope of scopes.rows) if (!await otherEnterpriseAdmins(client,scope.workspaceId,userId)) {
        if (!body.confirmTakeover) throw new HttpError(409,'LAST_ENTERPRISE_ADMIN','该用户是最后一名企业管理员，请确认停用并进入待接管');
        await governanceCase(client,userId,scope.workspaceId,'enterprise_takeover',body.reason!.trim());
      }
    }
    await client.query(
      `UPDATE user_access_policies SET status=COALESCE($2,status),can_use_platform=COALESCE($3,can_use_platform),
        can_generate_video=COALESCE($4,can_generate_video),
        video_generation_limit=CASE WHEN $5 THEN $6::integer ELSE video_generation_limit END,
        video_generation_used=COALESCE($7,video_generation_used),updated_at=now() WHERE user_id=$1`,
      [userId,body.status??null,body.canUsePlatform??null,body.canGenerateVideo??null,
        Object.hasOwn(body,'videoGenerationLimit'),body.videoGenerationLimit??null,body.videoGenerationUsed??null]);
    if (disabling) {
      await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[userId]);
      await lifecycleJob(client,userId,'access_cleanup',{reason:'ACCOUNT_SUSPENDED'});
    }
    await client.query(
      `INSERT INTO audit_logs(actor_user_id,action,resource_type,resource_id,request_id,result,details)
        VALUES($1,$2,'user',$3,$4,'success',$5::jsonb)`,
      [actorId,accessChanged?(disabling?'admin.account.suspended':'admin.account.reactivated'):'admin.user_policy.update',userId,requestId,
        JSON.stringify({reason:body.reason?.trim()??null,before:previous,after:{status:body.status??previous.status,canUsePlatform:body.canUsePlatform??previous.can_use_platform},confirmTakeover:body.confirmTakeover===true})]);
    if (accessChanged) await lifecycleJob(client,userId,'notification',{recipient:encryptSecret(target.email),subject:disabling?'账号已停用':'账号访问策略已更新',text:disabling?'你的账号已被平台管理员停用。如有疑问，请联系平台管理员。':'你的账号访问策略已更新，请重新登录确认。'});
    const result={user_id:userId};
    if (body.commandKey) await client.query('INSERT INTO account_lifecycle_commands(actor_id,command_key,fingerprint,result) VALUES($1,$2,$3,$4)',[actorId,body.commandKey,fingerprint,JSON.stringify(result)]);
    return result;
  });} catch(error) {
    await query(`INSERT INTO audit_logs(actor_user_id,action,resource_type,resource_id,request_id,result,details)
      VALUES($1,'admin.account_policy.rejected','user',$2,$3,'denied',$4::jsonb)`,
      [actorId,userId,requestId,JSON.stringify({code:error instanceof HttpError?error.code:'ACCOUNT_POLICY_FAILED'})]).catch(()=>undefined);
    throw error;
  }
}
