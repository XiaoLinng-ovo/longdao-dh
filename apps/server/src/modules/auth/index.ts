import type { FastifyInstance } from 'fastify';
import { hashPassword, verifyPassword } from '../../infrastructure/password.js';
import { HttpError } from '../../infrastructure/http.js';
import { createSession, getSessionUser, revokeSession, issueCsrfToken, SESSION_COOKIE, CSRF_COOKIE } from '../../infrastructure/session.js';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { uuidSchema } from '../../infrastructure/http.js';
import { audit } from '../../infrastructure/http.js';
import { fail, ok } from '../../types.js';
import { getWorkspaceSetting } from '../settings/service.js';

type LoginBody = { email?: string; password?: string; workspaceId?: string };
type RegisterBody = { email?: string; password?: string; displayName?: string; workspaceName?: string };
type ChangePasswordBody = { currentPassword?: string; newPassword?: string };

const REGISTER_PASSWORD_MIN_LENGTH = 8;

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
  app.post<{ Body: RegisterBody }>('/api/auth/register', {
    schema: {
      body: {
        type: 'object',
        required: ['email', 'password'],
        additionalProperties: false,
        properties: {
          email: { type: 'string', minLength: 1, maxLength: 254 },
          password: { type: 'string', minLength: 1, maxLength: 1024 },
          displayName: { type: 'string', minLength: 1, maxLength: 80 },
          workspaceName: { type: 'string', minLength: 1, maxLength: 120 },
        },
      },
    },
  }, async (request, reply) => {
    const email = request.body?.email?.trim().toLowerCase() ?? '';
    const password = request.body?.password ?? '';
    const displayName = request.body?.displayName?.trim() || email.split('@')[0] || '';
    const workspaceName = request.body?.workspaceName?.trim() || `${displayName}的工作空间`;

    if (!/^\S+@\S+$/.test(email)) return fail(request, reply, 400, 'INVALID_EMAIL', '请输入有效的邮箱地址');
    if (password.length < REGISTER_PASSWORD_MIN_LENGTH) {
      return fail(request, reply, 400, 'PASSWORD_TOO_SHORT', `密码至少需要 ${REGISTER_PASSWORD_MIN_LENGTH} 位`);
    }
    if (!displayName) return fail(request, reply, 400, 'INVALID_DISPLAY_NAME', '请输入显示名称');

    const passwordHash = await hashPassword(password);
    let created: { userId: string; workspaceId: string };
    try {
      created = await withTransaction(async (client) => {
        const existing = await client.query('SELECT 1 FROM users WHERE lower(email) = lower($1) LIMIT 1', [email]);
        if (existing.rowCount) {
          const duplicate = new Error('EMAIL_ALREADY_EXISTS');
          (duplicate as Error & { code?: string }).code = 'EMAIL_ALREADY_EXISTS';
          throw duplicate;
        }

        const organization = await client.query<{ id: string }>(
          'INSERT INTO organizations (name) VALUES ($1) RETURNING id',
          [`${workspaceName}组织`],
        );
        const workspace = await client.query<{ id: string }>(
          'INSERT INTO workspaces (organization_id, name) VALUES ($1, $2) RETURNING id',
          [organization.rows[0].id, workspaceName],
        );
        const user = await client.query<{ id: string; email: string; displayName: string }>(
          `INSERT INTO users (email, display_name, password_hash)
           VALUES ($1, $2, $3)
           RETURNING id, email, display_name AS "displayName"`,
          [email, displayName, passwordHash],
        );
        await client.query(
          `INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1, $2, 'brand_operator')`,
          [user.rows[0].id, workspace.rows[0].id],
        );
        await client.query(`INSERT INTO user_access_policies (user_id,video_generation_limit) VALUES ($1,3) ON CONFLICT (user_id) DO NOTHING`, [user.rows[0].id]);
        await client.query(`INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until)
          VALUES($1,$2,'trial',now())`, [organization.rows[0].id, user.rows[0].id]);
        return { userId: user.rows[0].id, workspaceId: workspace.rows[0].id };
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'EMAIL_ALREADY_EXISTS' || code === '23505') {
        return fail(request, reply, 409, 'EMAIL_ALREADY_EXISTS', '该邮箱已注册，请直接登录');
      }
      throw error;
    }

    const session = await createSession(created.userId, created.workspaceId);
    const csrfToken = issueCsrfToken();
    reply.header('set-cookie', [sessionCookie(session.token), csrfCookie(csrfToken)]);
    reply.header('x-csrf-token', csrfToken);
    return ok(request, {
      user: { id: created.userId, email, displayName, role: 'brand_operator' },
      workspaceId: created.workspaceId,
      expiresAt: session.expiresAt.toISOString(),
    });
  });

  app.post<{ Body: LoginBody }>('/api/auth/login', { schema: { body: { type: 'object', required: ['email', 'password'], additionalProperties: false, properties: { email: { type: 'string', minLength: 1, maxLength: 254 }, password: { type: 'string', minLength: 1, maxLength: 1024 }, workspaceId: uuidSchema } } } }, async (request, reply) => {
    if (!request.body?.email || !request.body.password) return fail(request, reply, 400, 'INVALID_LOGIN', 'email and password are required');
    const result = await query<{ id: string; email: string; displayName: string; passwordHash: string | null; workspaceId: string | null; role: string | null; status: string; canUsePlatform: boolean }>(
      `SELECT u.id, u.email, u.display_name AS "displayName", u.password_hash AS "passwordHash",
              (SELECT m.workspace_id FROM memberships m WHERE m.user_id = u.id ORDER BY m.created_at LIMIT 1) AS "workspaceId",
              (SELECT m.role FROM memberships m WHERE m.user_id = u.id ORDER BY m.created_at LIMIT 1) AS "role",
              COALESCE(p.status, 'active') AS status, COALESCE(p.can_use_platform, true) AS "canUsePlatform"
         FROM users u LEFT JOIN user_access_policies p ON p.user_id=u.id
        WHERE lower(u.email) = lower($1) LIMIT 1`, [request.body.email.trim()]);
    const user = result?.rows[0];
    if (!user || !await verifyPassword(request.body.password, user.passwordHash)) return fail(request, reply, 401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    if (user.status !== 'active' || !user.canUsePlatform) return fail(request, reply, 403, 'PLATFORM_ACCESS_DENIED', '当前账号已被管理员暂停使用');
    if (user.passwordHash?.startsWith('sha256$')) {
      await query('UPDATE users SET password_hash=$2 WHERE id=$1 AND password_hash=$3', [user.id, await hashPassword(request.body.password), user.passwordHash]);
    }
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
    if (!current?.rows[0] || !await verifyPassword(request.body.currentPassword ?? '', current.rows[0].passwordHash)) {
      return fail(request, reply, 400, 'INVALID_CURRENT_PASSWORD', '当前密码不正确');
    }

    const passwordHash = await hashPassword(newPassword);
    await withTransaction(async (client) => {
      await client.query('UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1', [sessionUser.id, passwordHash]);
      await audit(client, workspaceId, sessionUser.id, 'auth.password.change', 'user', sessionUser.id, request.requestId);
    });
    return ok(request, { changed: true, passwordMinLength: policy.passwordMinLength });
  });
}
