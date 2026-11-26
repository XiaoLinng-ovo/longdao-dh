import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError, audit } from '../../infrastructure/http.js';
import { hashPassword, verifyPassword } from '../../infrastructure/password.js';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { getSessionUser, hasSessionCookie, readCsrfCookie, readSessionToken } from '../../infrastructure/session.js';
import { fail, ok } from '../../types.js';
import { getWorkspaceSetting } from '../settings/service.js';
import { issueAccountEmailCode, notifyEmailChanged, verifyRegistrationEmailCode, RegistrationEmailDeliveryError } from './email-verification.js';

const emailProperty = { type: 'string', minLength: 3, maxLength: 254 };
const codeProperty = { type: 'string', pattern: '^[0-9]{6}$' };
const passwordProperty = { type: 'string', minLength: 1, maxLength: 1024 };
const profileSelect = 'SELECT id,email,display_name AS "displayName",phone FROM users WHERE id=$1';
type Profile = { id: string; email: string; displayName: string; phone: string | null };
type SecurityBody = { email?: string; verificationCode?: string; newPassword?: string; currentPassword?: string };

function csrf(request: FastifyRequest) {
  if (hasSessionCookie(request) && (!readCsrfCookie(request) || request.headers['x-csrf-token'] !== readCsrfCookie(request))) {
    throw new HttpError(403, 'CSRF_TOKEN_INVALID', '安全校验失败，请刷新页面后重试');
  }
}

async function accountUser(request: FastifyRequest) {
  csrf(request);
  const user = await getSessionUser(request);
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录');
  return user;
}

async function passwordMinimum(userId: string) {
  const memberships = await query<{workspaceId:string}>(`SELECT workspace_id AS "workspaceId" FROM memberships
    WHERE user_id=$1 AND status='active'`, [userId]);
  const policies = await Promise.all((memberships?.rows ?? []).map(row => getWorkspaceSetting(row.workspaceId, 'security')));
  return Math.max(12, ...policies.map(policy => policy.passwordMinLength));
}

function validEmail(value: string) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new HttpError(400, 'INVALID_EMAIL', '请输入有效的邮箱地址');
  return value;
}

export function registerAccountRoutes(app: FastifyInstance) {
  app.get('/api/auth/account', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const user = await getSessionUser(request);
    if (!user) return fail(request, reply, 401, 'UNAUTHENTICATED', '登录已失效，请重新登录');
    const profile = (await query<Profile>(profileSelect, [user.id]))!.rows[0];
    return ok(request, { ...profile, passwordMinLength: await passwordMinimum(user.id) });
  });

  app.put<{Body:{displayName?:string;phone?:string}}>('/api/auth/account', {schema:{body:{type:'object',additionalProperties:false,minProperties:1,properties:{
    displayName:{type:'string',minLength:1,maxLength:80}, phone:{type:'string',maxLength:40},
  }}}}, async (request, reply) => {
    const user = await accountUser(request);
    const displayName = request.body.displayName?.trim(), phone = request.body.phone?.trim();
    if (displayName === undefined && phone === undefined) return fail(request, reply, 400, 'EMPTY_PROFILE_UPDATE', '请选择要修改的账户信息');
    if (displayName !== undefined && (!displayName || /[\u0000-\u001f\u007f]/.test(displayName))) return fail(request, reply, 400, 'INVALID_DISPLAY_NAME', '请输入有效昵称');
    if (phone && (!/^[+0-9() .-]+$/.test(phone) || phone.replace(/\D/g,'').length < 5 || phone.replace(/\D/g,'').length > 20)) {
      return fail(request, reply, 400, 'INVALID_PHONE', '请输入有效联系电话');
    }
    const profile = await withTransaction(async client => {
      const result = await client.query<Profile>(`UPDATE users SET display_name=COALESCE($2,display_name),
        phone=CASE WHEN $3::boolean THEN $4 ELSE phone END,updated_at=now() WHERE id=$1 AND lifecycle_status='active'
        RETURNING id,email,display_name AS "displayName",phone`, [user.id,displayName ?? null,phone !== undefined,phone || null]);
      if(!result.rowCount)throw new HttpError(403,'ACCOUNT_CLOSED','账号已停止使用');
      if (user.workspaceId) await audit(client,user.workspaceId,user.id,'auth.profile.update','user',user.id,request.requestId);
      return result.rows[0];
    });
    return ok(request, profile);
  });

  for (const purpose of ['email_change','password_change','password_reset'] as const) {
    const path = purpose === 'email_change' ? 'email' : purpose === 'password_change' ? 'password' : 'forgot-password';
    app.post<{Body:SecurityBody}>(`/api/auth/${path}/email-code`, {schema:{body:{type:'object',additionalProperties:false,
      required:purpose === 'password_change' ? [] : ['email'], properties:purpose === 'password_change' ? {} : {email:emailProperty},
    }}}, async (request, reply) => {
      csrf(request);
      const user = purpose === 'password_reset' ? null : await accountUser(request);
      const email = validEmail(purpose === 'password_change' ? user!.email : request.body.email!.trim().toLowerCase());
      if (purpose === 'email_change') {
        if (email === user!.email.toLowerCase()) return fail(request, reply, 400, 'EMAIL_UNCHANGED', '请输入与当前绑定邮箱不同的新邮箱');
        if ((await query('SELECT id FROM users WHERE lower(email)=$1', [email]))?.rowCount) return fail(request, reply, 409, 'EMAIL_ALREADY_EXISTS', '该邮箱已被绑定');
      }
      const resetUser = purpose === 'password_reset' ? (await query<{id:string}>("SELECT id FROM users WHERE lower(email)=$1 AND lifecycle_status='active'", [email]))?.rows[0] : null;
      try {
        const result = await issueAccountEmailCode(email, request.ip, {purpose,userId:user?.id ?? resetUser?.id ?? null,currentEmail:user?.email ?? email});
        if (result.kind === 'account_changed') return fail(request, reply, 409, 'ACCOUNT_CHANGED', '账户信息已变更，请刷新页面后重试');
        if (result.kind === 'not_configured') return fail(request, reply, 503, 'EMAIL_SERVICE_NOT_CONFIGURED', '邮箱服务尚未配置，请联系平台管理员');
        if (result.kind === 'rate_limited') {
          reply.header('retry-after',String(result.retryAfterSeconds));
          return fail(request, reply, 429, 'EMAIL_CODE_RATE_LIMITED', `操作过于频繁，请 ${result.retryAfterSeconds} 秒后重试`);
        }
        return ok(request, {sent:true,expiresInSeconds:result.expiresInSeconds,retryAfterSeconds:result.retryAfterSeconds});
      } catch (error) {
        if (!(error instanceof RegistrationEmailDeliveryError)) throw error;
        request.log.warn({purpose}, 'Account verification email delivery failed');
        if (purpose === 'password_reset') return ok(request, {sent:true,expiresInSeconds:600,retryAfterSeconds:60});
        return fail(request, reply, 503, 'EMAIL_DELIVERY_FAILED', '验证码发送失败，请稍后重试');
      }
    });
  }

  for (const purpose of ['email_change','password_change','password_reset'] as const) {
    const path = purpose === 'email_change' ? 'email' : purpose === 'password_change' ? 'password' : 'forgot-password';
    app.route<{Body:SecurityBody}>({method:purpose === 'password_reset' ? 'POST' : 'PUT',url:`/api/auth/${path}`,
      schema:{body:{type:'object',additionalProperties:false,required:purpose === 'email_change' ? ['email','verificationCode','currentPassword'] : purpose === 'password_reset' ? ['email','verificationCode','newPassword'] : ['verificationCode','newPassword'],
        properties:{verificationCode:codeProperty,...(purpose !== 'password_change' ? {email:emailProperty} : {}),...(purpose === 'email_change' ? {currentPassword:passwordProperty} : {newPassword:passwordProperty})}}},
      handler:async (request, reply) => {
        csrf(request);
        const user = purpose === 'password_reset' ? null : await accountUser(request);
        const email = validEmail(purpose === 'password_change' ? user!.email : request.body.email!.trim().toLowerCase());
        const target = user ?? (await query<{id:string;email:string}>('SELECT id,email FROM users WHERE lower(email)=$1', [email]))?.rows[0];
        if (!target) return fail(request, reply, 400, 'EMAIL_CODE_INVALID', '验证码无效或已过期，请重新获取');
        const minimum = purpose === 'email_change' ? 0 : await passwordMinimum(target.id);
        if (purpose !== 'email_change' && request.body.newPassword!.length < minimum) return fail(request, reply, 400, 'PASSWORD_TOO_SHORT', `密码至少需要 ${minimum} 位`);
        let outcome: {kind:string;profile?:Profile};
        try {
          outcome = await withTransaction(async client => {
            const current = (await client.query<Profile & {passwordHash:string|null}>("SELECT id,email,display_name AS \"displayName\",phone,password_hash AS \"passwordHash\" FROM users WHERE id=$1 AND lifecycle_status='active' FOR UPDATE", [target.id])).rows[0];
            if (!current || current.email.toLowerCase() !== target.email.toLowerCase()) return {kind:'invalid'};
            if (purpose === 'email_change') {
              await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`registration-email:${email}`]);
              if ((await client.query('SELECT id FROM users WHERE lower(email)=$1',[email])).rowCount) return {kind:'duplicate'};
            }
            const verified = await verifyRegistrationEmailCode(client,email,request.body.verificationCode!,{purpose,userId:target.id,currentEmail:current.email});
            // Return failures, rather than throwing, so failed-attempt counters commit.
            if (verified.kind !== 'valid') return {kind:'invalid'};
            if (purpose === 'email_change' && !await verifyPassword(request.body.currentPassword!,current.passwordHash)) return {kind:'password_invalid'};
            const profile = purpose === 'email_change'
              ? (await client.query<Profile>('UPDATE users SET email=$2,updated_at=now() WHERE id=$1 RETURNING id,email,display_name AS "displayName",phone',[target.id,email])).rows[0]
              : undefined;
            if (purpose !== 'email_change') await client.query('UPDATE users SET password_hash=$2,updated_at=now() WHERE id=$1',[target.id,await hashPassword(request.body.newPassword!)]);
            const token = user ? readSessionToken(request) : undefined;
            const keepHash = token ? createHash('sha256').update(token).digest('hex') : null;
            await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND ($2::text IS NULL OR token_hash<>$2)',[target.id,keepHash]);
            await client.query('UPDATE registration_email_verification_codes SET consumed_at=now() WHERE subject_user_id=$1 AND consumed_at IS NULL',[target.id]);
            if (user?.workspaceId) await audit(client,user.workspaceId,user.id,`auth.${purpose}`,'user',user.id,request.requestId);
            return {kind:'changed',profile};
          });
        } catch (error) {
          if ((error as {code?:string}).code === '23505') return fail(request, reply, 409, 'EMAIL_ALREADY_EXISTS', '该邮箱已被绑定');
          throw error;
        }
        if (outcome.kind === 'duplicate') return fail(request, reply, 409, 'EMAIL_ALREADY_EXISTS', '该邮箱已被绑定');
        if (outcome.kind === 'password_invalid') return fail(request, reply, 400, 'INVALID_CURRENT_PASSWORD', '当前密码不正确，请重新获取验证码后重试');
        if (outcome.kind !== 'changed') return fail(request, reply, 400, 'EMAIL_CODE_INVALID', '验证码无效或已过期，请重新获取');
        let securityNoticeSent = true;
        if (purpose === 'email_change') {
          try { await notifyEmailChanged(target.email); } catch { securityNoticeSent=false; request.log.warn('Email change security notification failed'); }
        }
        return ok(request, {changed:true,profile:outcome.profile,passwordMinLength:minimum || undefined,securityNoticeSent});
      },
    });
  }
}
