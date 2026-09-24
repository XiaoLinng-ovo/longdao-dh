import type { FastifyInstance } from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createSession, getSessionUser, revokeSession, issueCsrfToken, SESSION_COOKIE, CSRF_COOKIE } from '../../infrastructure/session.js';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { uuidSchema } from '../../infrastructure/http.js';
import { audit } from '../../infrastructure/http.js';
import { fail, ok } from '../../types.js';
import { getWorkspaceSetting } from '../settings/service.js';

type LoginBody = { email?: string; password?: string; workspaceId?: string };
type ChangePasswordBody = { currentPassword?: string; newPassword?: string };

function validPassword(password: string, stored: string | null) {
  if (!stored) return false;
  const [algorithm, expected] = stored.split('$', 2);
  if (algorithm !== 'sha256' || !expected) return false;
  const actual = createHash('sha256').update(password).digest('hex');
  return expected.length === actual.length && timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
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
  app.post<{ Body: LoginBody }>('/api/auth/login', { schema: { body: { type: 'object', required: ['email', 'password'], additionalProperties: false, properties: { email: { type: 'string', minLength: 1, maxLength: 254 }, password: { type: 'string', minLength: 1, maxLength: 1024 }, workspaceId: uuidSchema } } } }, async (request, reply) => {
    if (!request.body?.email || !request.body.password) return fail(request, reply, 400, 'INVALID_LOGIN', 'email and password are required');
    const result = await query<{ id: string; email: string; displayName: string; passwordHash: string | null; workspaceId: string | null; role: string | null }>(
      `SELECT u.id, u.email, u.display_name AS "displayName", u.password_hash AS "passwordHash",
              (SELECT m.workspace_id FROM memberships m WHERE m.user_id = u.id ORDER BY m.created_at LIMIT 1) AS "workspaceId",
              (SELECT m.role FROM memberships m WHERE m.user_id = u.id ORDER BY m.created_at LIMIT 1) AS "role"
         FROM users u WHERE lower(u.email) = lower($1) LIMIT 1`, [request.body.email.trim()]);
    const user = result?.rows[0];
    if (!user || !validPassword(request.body.password, user.passwordHash)) return fail(request, reply, 401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    const workspaceId = request.body.workspaceId ?? user.workspaceId;
    if (workspaceId) {
      const membership = await query('SELECT 1 FROM memberships WHERE user_id=$1 AND workspace_id=$2', [user.id, workspaceId]);
      if (!membership?.rowCount) return fail(request, reply, 403, 'WORKSPACE_ACCESS_DENIED');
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

  app.put<{ Body: ChangePasswordBody }>('/api/auth/password', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['currentPassword', 'newPassword'],
        properties: {
          currentPassword: { type: 'string', minLength: 1, maxLength: 1024 },
          newPassword: { type: 'string', minLength: 1, maxLength: 1024 },
        },
      },
    },
  }, async (request, reply) => {
    const sessionUser = await getSessionUser(request);
    if (!sessionUser) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');
    if (!sessionUser.workspaceId) return fail(request, reply, 403, 'WORKSPACE_ACCESS_DENIED');
    const workspaceId = sessionUser.workspaceId;
    const policy = await getWorkspaceSetting(workspaceId, 'security');
    const newPassword = request.body.newPassword ?? '';
    if (newPassword.length < policy.passwordMinLength) {
      return fail(request, reply, 400, 'PASSWORD_TOO_SHORT', `密码至少需要 ${policy.passwordMinLength} 位`);
    }

    const current = await query<{ passwordHash: string | null }>(
      'SELECT password_hash AS "passwordHash" FROM users WHERE id=$1',
      [sessionUser.id],
    );
    if (!current?.rows[0] || !validPassword(request.body.currentPassword ?? '', current.rows[0].passwordHash)) {
      return fail(request, reply, 400, 'INVALID_CURRENT_PASSWORD', '当前密码不正确');
    }

    const passwordHash = `sha256$${createHash('sha256').update(newPassword).digest('hex')}`;
    await withTransaction(async (client) => {
      await client.query('UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1', [sessionUser.id, passwordHash]);
      await audit(client, workspaceId, sessionUser.id, 'auth.password.change', 'user', sessionUser.id, request.requestId);
    });
    return ok(request, { changed: true, passwordMinLength: policy.passwordMinLength });
  });
}
