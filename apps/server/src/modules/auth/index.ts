import { isIP } from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hashPassword, verifyPassword } from '../../infrastructure/password.js';
import { HttpError } from '../../infrastructure/http.js';
import { createSession, getSessionUser, revokeSession, issueCsrfToken, SESSION_COOKIE, CSRF_COOKIE } from '../../infrastructure/session.js';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { uuidSchema } from '../../infrastructure/http.js';
import { audit } from '../../infrastructure/http.js';
import { fail, ok } from '../../types.js';
import { registerAccountRoutes } from './account.js';
import {
  hasRegistrationVerificationSecret,
  issueRegistrationEmailCode,
  RegistrationEmailDeliveryError,
  registrationEmailVerificationConfigured,
  verifyRegistrationEmailCode,
} from './email-verification.js';
import { registrationInvitationRequired, resolveRegistrationInvitation } from './registration-invitation.js';

type LoginBody = { email?: string; password?: string; workspaceId?: string };
type RegisterBody = { email?: string; password?: string; verificationCode?: string; invitationCode?: string; displayName?: string; workspaceName?: string };
type RegistrationEmailCodeBody = { email?: string; invitationCode?: string };
type RegistrationCodeFailure = Exclude<Awaited<ReturnType<typeof verifyRegistrationEmailCode>>, { kind: 'valid' }>;
type RegistrationOutcome =
  | { kind: 'created'; userId: string; workspaceId: null }
  | { kind: 'duplicate' }
  | { kind: 'invitation_failed'; reason: 'required' | 'invalid' }
  | { kind: 'verification_failed'; verification: RegistrationCodeFailure };

const REGISTER_PASSWORD_MIN_LENGTH = 12;

function isLoopbackAddress(address: string | undefined) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function registrationRequestIp(request: FastifyRequest) {
  const forwardedAddress = request.headers['cf-connecting-ip'];
  const peerAddress = request.socket.remoteAddress;
  if (isLoopbackAddress(peerAddress) && typeof forwardedAddress === 'string') {
    const candidate = forwardedAddress.trim();
    if (isIP(candidate)) return candidate;
  }
  return request.ip || null;
}

function sessionCookie(token: string) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `ld_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`;
}

function csrfCookie(token: string) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${CSRF_COOKIE}=${encodeURIComponent(token)}; SameSite=Lax; Path=/; Max-Age=604800${secure}`;
}

function expiredSessionCookie() {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

function expiredCsrfCookie() {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${CSRF_COOKIE}=; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

export async function registerAuthRoutes(app: FastifyInstance) {
  registerAccountRoutes(app);
  app.post<{ Body: RegistrationEmailCodeBody }>('/api/auth/register/email-code', {
    schema: {
      body: {
        type: 'object',
        required: ['email'],
        additionalProperties: false,
        properties: {
          email: { type: 'string', minLength: 1, maxLength: 254 },
          invitationCode: { type: 'string', maxLength: 200 },
        },
      },
    },
  }, async (request, reply) => {
    const email = request.body?.email?.trim().toLowerCase() ?? '';
    const invitationCode = request.body?.invitationCode?.trim() ?? '';
    if (!/^\S+@\S+$/.test(email)) return fail(request, reply, 400, 'INVALID_EMAIL', '请输入有效的邮箱地址');
    if (!await registrationEmailVerificationConfigured()) {
      return fail(request, reply, 503, 'EMAIL_SERVICE_NOT_CONFIGURED', '邮箱服务尚未配置，暂时无法发送验证码');
    }

    try {
      const result = await issueRegistrationEmailCode(email, registrationRequestIp(request), invitationCode);
      if (result.kind === 'already_registered') {
        return fail(request, reply, 409, 'EMAIL_ALREADY_EXISTS', '该邮箱已注册，请直接登录');
      }
      if (result.kind === 'rate_limited') {
        reply.header('retry-after', String(result.retryAfterSeconds));
        return fail(
          request,
          reply,
          429,
          'EMAIL_CODE_RATE_LIMITED',
          `验证码发送过于频繁，请在 ${result.retryAfterSeconds} 秒后重试`,
        );
      }
      if (result.kind === 'invitation_required') {
        return fail(request, reply, 400, 'REGISTRATION_INVITATION_REQUIRED', '当前仅支持邀请注册，请输入邀请码');
      }
      if (result.kind === 'invalid_invitation') {
        return fail(request, reply, 400, 'INVALID_REGISTRATION_INVITATION', '邀请码无效、已过期或已被使用');
      }
      if (result.kind === 'not_configured') {
        return fail(request, reply, 503, 'EMAIL_SERVICE_NOT_CONFIGURED', '邮箱服务尚未配置，暂时无法发送验证码');
      }
      reply.header('cache-control', 'no-store');
      return ok(request, {
        sent: true,
        expiresInSeconds: result.expiresInSeconds,
        retryAfterSeconds: result.retryAfterSeconds,
      });
    } catch (error) {
      if (error instanceof RegistrationEmailDeliveryError) {
        request.log.error({ err: error }, 'Registration email delivery failed');
        return fail(request, reply, 502, 'EMAIL_DELIVERY_FAILED', '验证码邮件发送失败，请检查邮箱服务配置或稍后重试');
      }
      throw error;
    }
  });

  app.post<{ Body: RegisterBody }>('/api/auth/register', {
    schema: {
      body: {
        type: 'object',
        required: ['email', 'password', 'verificationCode'],
        additionalProperties: false,
        properties: {
          email: { type: 'string', minLength: 1, maxLength: 254 },
          password: { type: 'string', minLength: 1, maxLength: 1024 },
          verificationCode: { type: 'string', minLength: 6, maxLength: 6, pattern: '^[0-9]{6}$' },
          invitationCode: { type: 'string', maxLength: 200 },
          displayName: { type: 'string', minLength: 1, maxLength: 80 },
          workspaceName: { type: 'string', minLength: 1, maxLength: 120 },
        },
      },
    },
  }, async (request, reply) => {
    const email = request.body?.email?.trim().toLowerCase() ?? '';
    const password = request.body?.password ?? '';
    const verificationCode = request.body?.verificationCode?.trim() ?? '';
    const invitationCode = request.body?.invitationCode?.trim() ?? '';
    const displayName = request.body?.displayName?.trim() || email.split('@')[0] || '';

    if (!/^\S+@\S+$/.test(email)) return fail(request, reply, 400, 'INVALID_EMAIL', '请输入有效的邮箱地址');
    if (password.length < REGISTER_PASSWORD_MIN_LENGTH) {
      return fail(request, reply, 400, 'PASSWORD_TOO_SHORT', `密码至少需要 ${REGISTER_PASSWORD_MIN_LENGTH} 位`);
    }
    if (!displayName) return fail(request, reply, 400, 'INVALID_DISPLAY_NAME', '请输入显示名称');
    if (registrationInvitationRequired() && !invitationCode) {
      return fail(request, reply, 400, 'REGISTRATION_INVITATION_REQUIRED', '当前仅支持邀请注册，请输入邀请码');
    }
    if (!hasRegistrationVerificationSecret()) {
      return fail(request, reply, 503, 'EMAIL_VERIFICATION_NOT_CONFIGURED', '邮箱验证码服务尚未配置，暂时无法注册');
    }

    let outcome: RegistrationOutcome;
    try {
      outcome = await withTransaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,8671))', [email]);
        const existing = await client.query('SELECT 1 FROM users WHERE lower(email) = lower($1) LIMIT 1', [email]);
        if (existing.rowCount) return { kind: 'duplicate' };

        const invitation = await resolveRegistrationInvitation(client, email, invitationCode);
        if (invitation.kind === 'required') return { kind: 'invitation_failed', reason: 'required' };
        if (invitation.kind === 'invalid') return { kind: 'invitation_failed', reason: 'invalid' };

        const verification = await verifyRegistrationEmailCode(client, email, verificationCode);
        if (verification.kind !== 'valid') return { kind: 'verification_failed', verification };
        const invitationId = invitation.kind === 'valid' ? invitation.id : null;
        if (verification.invitationId !== invitationId) {
          return { kind: 'invitation_failed', reason: 'invalid' };
        }

        const passwordHash = await hashPassword(password);

        const user = await client.query<{ id: string; email: string; displayName: string }>(
          `INSERT INTO users (email, display_name, password_hash)
           VALUES ($1, $2, $3)
           RETURNING id, email, display_name AS "displayName"`,
          [email, displayName, passwordHash],
        );
        await client.query(`INSERT INTO user_access_policies (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [user.rows[0].id]);
        if (invitation.kind === 'valid') {
          await client.query('UPDATE billing_invitations SET used_at = now() WHERE id = $1', [invitation.id]);
        }
        await audit(client, null, user.rows[0].id, 'auth.register', 'user', user.rows[0].id, request.requestId);
        return { kind: 'created', userId: user.rows[0].id, workspaceId: null };
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '23505') {
        return fail(request, reply, 409, 'EMAIL_ALREADY_EXISTS', '该邮箱已注册，请直接登录');
      }
      throw error;
    }

    if (outcome.kind === 'duplicate') {
      return fail(request, reply, 409, 'EMAIL_ALREADY_EXISTS', '该邮箱已注册，请直接登录');
    }
    if (outcome.kind === 'invitation_failed') {
      if (outcome.reason === 'required') {
        return fail(request, reply, 400, 'REGISTRATION_INVITATION_REQUIRED', '当前仅支持邀请注册，请输入邀请码');
      }
      return fail(request, reply, 400, 'INVALID_REGISTRATION_INVITATION', '邀请码无效、已过期或已被使用');
    }
    if (outcome.kind === 'verification_failed') {
      const verification = outcome.verification;
      if (verification.kind === 'missing') {
        return fail(request, reply, 400, 'EMAIL_VERIFICATION_REQUIRED', '请先获取邮箱验证码');
      }
      if (verification.kind === 'expired') {
        return fail(request, reply, 400, 'EMAIL_VERIFICATION_CODE_EXPIRED', '验证码已过期，请重新获取');
      }
      if (verification.kind === 'too_many_attempts') {
        return fail(request, reply, 429, 'EMAIL_VERIFICATION_TOO_MANY_ATTEMPTS', '验证码错误次数过多，请重新获取');
      }
      return fail(
        request,
        reply,
        400,
        'INVALID_EMAIL_VERIFICATION_CODE',
        `验证码不正确，还可尝试 ${verification.attemptsRemaining} 次`,
      );
    }

    const created = outcome;
    const session = await createSession(created.userId, created.workspaceId);
    const csrfToken = issueCsrfToken();
    reply.header('set-cookie', [sessionCookie(session.token), csrfCookie(csrfToken)]);
    reply.header('x-csrf-token', csrfToken);
    return ok(request, {
      user: { id: created.userId, email, displayName, role: null },
      workspaceId: created.workspaceId,
      expiresAt: session.expiresAt.toISOString(),
    });
  });

  app.post<{ Body: LoginBody }>('/api/auth/login', { schema: { body: { type: 'object', required: ['email', 'password'], additionalProperties: false, properties: { email: { type: 'string', minLength: 1, maxLength: 254 }, password: { type: 'string', minLength: 1, maxLength: 1024 }, workspaceId: uuidSchema } } } }, async (request, reply) => {
    if (!request.body?.email || !request.body.password) return fail(request, reply, 400, 'INVALID_LOGIN', '请输入邮箱和密码');
    const result = await query<{ id: string; email: string; displayName: string; passwordHash: string | null; workspaceId: string | null; role: string | null; isPlatformAdmin: boolean; hasEnterprise: boolean; status: string; canUsePlatform: boolean }>(
      `SELECT u.id, u.email, u.display_name AS "displayName", u.password_hash AS "passwordHash",
              (SELECT m.workspace_id FROM memberships m JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id
                WHERE m.user_id = u.id AND m.status='active' AND o.status='active' ORDER BY m.created_at LIMIT 1) AS "workspaceId",
              EXISTS(SELECT 1 FROM platform_administrators pa WHERE pa.user_id=u.id) AS "isPlatformAdmin",
              EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.status<>'removed') AS "hasEnterprise",
              CASE WHEN EXISTS(SELECT 1 FROM platform_administrators pa WHERE pa.user_id=u.id) THEN 'platform_admin' ELSE
                (SELECT m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id
                  WHERE m.user_id=u.id AND m.status='active' AND o.status='active' AND m.role<>'platform_admin' ORDER BY m.created_at LIMIT 1) END AS role,
              COALESCE(p.status, 'active') AS status, COALESCE(p.can_use_platform, true) AS "canUsePlatform"
         FROM users u LEFT JOIN user_access_policies p ON p.user_id=u.id
        WHERE lower(u.email) = lower($1) AND u.lifecycle_status='active' LIMIT 1`, [request.body.email.trim()]);
    const user = result?.rows[0];
    if (!user || !await verifyPassword(request.body.password, user.passwordHash)) return fail(request, reply, 401, 'INVALID_CREDENTIALS', '邮箱或密码错误，请重新输入');
    if (user.status !== 'active' || !user.canUsePlatform) return fail(request, reply, 403, 'PLATFORM_ACCESS_DENIED', '当前账号已被管理员暂停使用');
    if (user.passwordHash?.startsWith('sha256$')) {
      await query('UPDATE users SET password_hash=$2 WHERE id=$1 AND password_hash=$3', [user.id, await hashPassword(request.body.password), user.passwordHash]);
    }
    const workspaceId = request.body.workspaceId ?? user.workspaceId;
    if (!user.isPlatformAdmin && !workspaceId && user.hasEnterprise) return fail(request, reply, 403, 'WORKSPACE_ACCESS_DENIED', '企业或成员已被停用，请联系管理员');
    if (workspaceId) {
      const membership = await query<{role:string}>(`SELECT m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
        JOIN organizations o ON o.id=w.organization_id WHERE m.user_id=$1 AND m.workspace_id=$2 AND m.status='active'
        AND o.status='active' AND (m.role<>'platform_admin' OR $3::boolean)`, [user.id, workspaceId, user.isPlatformAdmin]);
      if (!membership?.rowCount) return fail(request, reply, 403, 'WORKSPACE_ACCESS_DENIED');
      if (!user.isPlatformAdmin) user.role=membership.rows[0].role;
    }
    const session = await createSession(user.id, workspaceId);
    const csrfToken = issueCsrfToken();
    reply.header('set-cookie', [sessionCookie(session.token), csrfCookie(csrfToken)]);
    reply.header('x-csrf-token', csrfToken);
    return ok(request, { user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role }, workspaceId: request.body.workspaceId ?? user.workspaceId, expiresAt: session.expiresAt.toISOString() });
  });

  app.get('/api/auth/csrf', async (request, reply) => {
    const csrfToken = issueCsrfToken();
    reply.header('set-cookie', csrfCookie(csrfToken));
    reply.header('x-csrf-token', csrfToken);
    return ok(request, { csrfToken });
  });

  app.get('/api/auth/me', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');
    return ok(request, user);
  });

  app.post('/api/auth/logout', async (request, reply) => {
    await revokeSession(request);
    reply.header('set-cookie', [expiredSessionCookie(), expiredCsrfCookie()]);
    return ok(request, { loggedOut: true });
  });

}
