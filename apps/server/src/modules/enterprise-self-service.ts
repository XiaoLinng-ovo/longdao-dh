import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { audit, HttpError, tenantAdmin, workspaceUser, uuidSchema } from '../infrastructure/http.js';
import { withTransaction } from '../infrastructure/postgres.js';
import { createSession, getSessionUser, hasSessionCookie, issueCsrfToken, readCsrfCookie } from '../infrastructure/session.js';
import { verifyPassword } from '../infrastructure/password.js';
import { ok } from '../types.js';
import { assertActiveAccount, lifecycleJob } from './account-lifecycle.js';

const nameSchema = { type: 'string', minLength: 1, maxLength: 160, pattern: '.*\\S.*' };
const body = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', additionalProperties: false, properties, required });

function csrf(request: FastifyRequest) {
  if (hasSessionCookie(request) && (!readCsrfCookie(request) || request.headers['x-csrf-token'] !== readCsrfCookie(request))) {
    throw new HttpError(403, 'CSRF_TOKEN_INVALID', '安全验证已失效，请刷新后重试');
  }
}

function setSession(reply: FastifyReply, session: Awaited<ReturnType<typeof createSession>>) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const token = issueCsrfToken();
  reply.header('set-cookie', [
    `ld_session=${session.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`,
    `ld_csrf=${token}; SameSite=Lax; Path=/; Max-Age=604800${secure}`,
  ]);
  reply.header('x-csrf-token', token);
}

// Recheck authority after administrative locks, so a concurrent demotion cannot authorize a stale request.
export async function assertEnterpriseAdmin(client: PoolClient, userId: string, workspaceId: string) {
  const valid = await client.query(`SELECT 1 FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
    JOIN organizations o ON o.id=w.organization_id LEFT JOIN user_access_policies p ON p.user_id=m.user_id
    WHERE m.user_id=$1 AND m.workspace_id=$2 AND m.role='tenant_admin' AND m.status='active'
    AND o.status='active' AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`, [userId, workspaceId]);
  if (!valid.rowCount) throw new HttpError(403, 'ENTERPRISE_ADMIN_REQUIRED', '当前账号已无企业管理权限，请刷新页面');
}

async function lockEnterprise(client: PoolClient, workspaceId: string) {
  await client.query('SELECT pg_advisory_xact_lock(86718672)');
  const row = (await client.query<{id: string}>(`SELECT o.id FROM organizations o JOIN workspaces w ON w.organization_id=o.id
    WHERE w.id=$1 AND o.status='active' FOR UPDATE OF o`, [workspaceId])).rows[0];
  if (!row) throw new HttpError(403, 'WORKSPACE_ACCESS_DENIED', '企业不可用');
  return row.id;
}

export function registerEnterpriseSelfServiceRoutes(app: FastifyInstance) {
  app.post<{Body: {name: string}}>('/api/auth/enterprise/create', {schema: {body: body({name: nameSchema}, ['name'])}}, async (request, reply) => {
    csrf(request);
    const user = await getSessionUser(request);
    if (!user) throw new HttpError(401, 'UNAUTHENTICATED', '请先注册或登录账号');
    if (user.isPlatformAdmin) throw new HttpError(403, 'PLATFORM_IDENTITY_PROTECTED', '请使用普通账号创建企业');
    const name = request.body.name.trim();
    const result = await withTransaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(86718672)');
      await assertActiveAccount(client,user.id);
      if ((await client.query(`SELECT 1 FROM user_access_policies WHERE user_id=$1 AND (status<>'active' OR NOT can_use_platform)
        UNION ALL SELECT 1 FROM platform_administrators WHERE user_id=$1`, [user.id])).rowCount) throw new HttpError(403, 'ACCOUNT_UNAVAILABLE', '当前账号不可创建企业');
      const existing = (await client.query<{workspaceId: string; organizationId: string; name: string; role: string; status: string; organizationStatus: string}>(
        `SELECT m.workspace_id AS "workspaceId",o.id AS "organizationId",o.name,m.role,m.status,o.status AS "organizationStatus"
         FROM memberships m JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id
         WHERE m.user_id=$1 AND m.status<>'removed' ORDER BY m.created_at LIMIT 1`, [user.id])).rows[0];
      if (existing) {
        if (existing.role==='tenant_admin' && existing.status==='active' && existing.organizationStatus==='active' && existing.name===name) return existing;
        throw new HttpError(409, 'ACCOUNT_ALREADY_IN_ENTERPRISE', '账号已有企业，请先完成交接并退出原企业');
      }
      const organization = (await client.query<{id: string}>('INSERT INTO organizations(name) VALUES($1) RETURNING id', [name])).rows[0];
      const workspace = (await client.query<{id: string}>('INSERT INTO workspaces(organization_id,name) VALUES($1,$2) RETURNING id', [organization.id, name])).rows[0];
      await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')", [user.id, workspace.id]);
      await client.query(`INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until)
        VALUES($1,$2,'trial',now())`, [organization.id, user.id]);
      await client.query('UPDATE sessions SET workspace_id=$2 WHERE user_id=$1 AND workspace_id IS NULL AND revoked_at IS NULL', [user.id, workspace.id]);
      await audit(client, workspace.id, user.id, 'enterprise.self_create', 'enterprise', organization.id, request.requestId);
      return {organizationId: organization.id, workspaceId: workspace.id, name};
    });
    setSession(reply, await createSession(user.id, result.workspaceId));
    return ok(request, result);
  });

  app.patch<{Body: {name: string}}>('/api/v1/enterprise', {schema: {body: body({name: nameSchema}, ['name'])}}, async request => {
    const user = await tenantAdmin(request);
    csrf(request);
    const name = request.body.name.trim();
    await withTransaction(async client => {
      const organizationId = await lockEnterprise(client, user.workspaceId);
      await assertEnterpriseAdmin(client, user.id, user.workspaceId);
      await client.query('UPDATE organizations SET name=$2,updated_at=now() WHERE id=$1', [organizationId, name]);
      await client.query('UPDATE workspaces SET name=$2 WHERE id=$1', [user.workspaceId, name]);
      await audit(client, user.workspaceId, user.id, 'enterprise.profile.update', 'enterprise', organizationId, request.requestId);
    });
    return ok(request, {saved: true, name});
  });

  app.post<{Body: {memberId: string}}>('/api/v1/enterprise/handover', {schema: {body: body({memberId: uuidSchema}, ['memberId'])}}, async request => {
    const user = await tenantAdmin(request);
    csrf(request);
    await withTransaction(async client => {
      const organizationId = await lockEnterprise(client, user.workspaceId);
      await assertEnterpriseAdmin(client, user.id, user.workspaceId);
      const target = (await client.query<{userId: string}>(`SELECT m.user_id AS "userId" FROM memberships m
        LEFT JOIN user_access_policies p ON p.user_id=m.user_id WHERE m.id=$1 AND m.workspace_id=$2 AND m.user_id<>$3
        AND m.status='active' AND m.role IN ('tenant_admin','brand_operator') AND COALESCE(p.status,'active')='active'
        AND COALESCE(p.can_use_platform,true) AND NOT EXISTS(SELECT 1 FROM platform_administrators pa WHERE pa.user_id=m.user_id)
        FOR UPDATE OF m`, [request.body.memberId, user.workspaceId, user.id])).rows[0];
      if (!target) throw new HttpError(400, 'HANDOVER_TARGET_INVALID', '请选择本企业正常使用的其他成员');
      await client.query("UPDATE memberships SET role='tenant_admin' WHERE id=$1", [request.body.memberId]);
      await client.query("UPDATE memberships SET role='brand_operator' WHERE workspace_id=$1 AND user_id=$2", [user.workspaceId, user.id]);
      await client.query(`UPDATE enterprise_invitations SET revoked_at=now() WHERE workspace_id=$1
        AND lower(email)=(SELECT lower(email) FROM users WHERE id=$2) AND used_at IS NULL`, [user.workspaceId, user.id]);
      await client.query('UPDATE billing_accounts SET owner_user_id=$3 WHERE organization_id=$1 AND owner_user_id=$2', [organizationId, user.id, target.userId]);
      await audit(client, user.workspaceId, user.id, 'enterprise.admin.handover', 'membership', request.body.memberId, request.requestId);
    });
    return ok(request, {saved: true});
  });

  app.post<{Body:{currentPassword?:string}}>('/api/v1/enterprise/leave', {schema:{body:body({currentPassword:{type:'string',minLength:1,maxLength:1024}},[])}}, async (request, reply) => {
    const user = await getSessionUser(request);
    if(!user) throw new HttpError(401,'UNAUTHENTICATED','请重新登录');
    if(!user.workspaceId) throw new HttpError(409,'NO_ENTERPRISE','当前账号没有可退出的企业');
    const workspaceId=user.workspaceId;
    csrf(request);
    await withTransaction(async client => {
      const organizationId = await lockEnterprise(client, workspaceId);
      await assertActiveAccount(client,user.id);
      const membership = (await client.query<{id: string; role: string}>(
        "SELECT id,role FROM memberships WHERE user_id=$1 AND workspace_id=$2 AND status='active' FOR UPDATE", [user.id, user.workspaceId])).rows[0];
      if (!membership) throw new HttpError(403, 'WORKSPACE_ACCESS_DENIED');
      if (membership.role==='tenant_admin' && !(await client.query(`SELECT 1 FROM memberships m LEFT JOIN user_access_policies p ON p.user_id=m.user_id
        WHERE m.workspace_id=$1 AND m.user_id<>$2 AND m.role='tenant_admin' AND m.status='active'
        AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`, [user.workspaceId, user.id])).rowCount) {
        throw new HttpError(409, 'LAST_ENTERPRISE_ADMIN', '请先交接给另一名有效企业管理员，再退出企业');
      }
      if ((await client.query('SELECT 1 FROM billing_accounts WHERE organization_id=$1 AND owner_user_id=$2', [organizationId, user.id])).rowCount) {
        throw new HttpError(409, 'BILLING_OWNER_HANDOVER_REQUIRED', '请先交接企业管理及订阅负责人，再退出企业');
      }
      if(membership.role==='tenant_admin'||membership.role==='platform_admin') {
        const identity=(await client.query<{password_hash:string|null}>('SELECT password_hash FROM users WHERE id=$1',[user.id])).rows[0];
        if(!request.body?.currentPassword || !await verifyPassword(request.body.currentPassword,identity.password_hash))
          throw new HttpError(400,'INVALID_CURRENT_PASSWORD','管理员退出企业需要验证当前密码');
      }
      await client.query("UPDATE memberships SET status='removed' WHERE id=$1", [membership.id]);
      await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [user.id]);
      await lifecycleJob(client,user.id,'access_cleanup',{reason:'WORKSPACE_ACCESS_REVOKED',workspaceId:user.workspaceId});
      await audit(client, user.workspaceId, user.id, 'enterprise.member.leave', 'membership', membership.id, request.requestId);
    });
    setSession(reply, await createSession(user.id, null));
    return ok(request, {left: true});
  });
}
