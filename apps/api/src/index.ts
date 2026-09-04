import type { D1Database } from '@cloudflare/workers-types';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { checkDatabase } from './db';
import { clearSessionCookie, readSessionCookie, writeSessionCookie } from './auth/cookies';
import { logAuthEvent } from './auth/log';
import { verifyPassword } from './auth/password';
import { createSession, resolveSession, revokeSession } from './auth/session';
import { findUserForLogin } from './auth/service';
import type { LoginRequest } from './auth/types';

type AppVariables = {
  requestId: string;
};

type AppEnv = {
  Bindings: {
    DB?: D1Database;
  };
  Variables: AppVariables;
};

const app = new Hono<AppEnv>();

app.use('*', async (context, next) => {
  const requestId = crypto.randomUUID();
  context.set('requestId', requestId);
  context.header('X-Request-ID', requestId);
  await next();
});

function responseError(context: Context<AppEnv>, code: string, status: 400 | 401 | 503) {
  return context.json({ code, data: null, requestId: context.get('requestId') }, status);
}

app.get('/api/health', async (context) => {
  const database = await checkDatabase(context.env.DB);

  return context.json({
    code: 'OK',
    data: {
      status: database === 'connected' ? 'healthy' : 'degraded',
      database,
    },
    requestId: context.get('requestId'),
  });
});

app.post('/api/auth/login', async (context) => {
  if (!context.env.DB) return responseError(context, 'DATABASE_UNAVAILABLE', 503);

  let body: LoginRequest;
  try {
    body = await context.req.json<LoginRequest>();
  } catch {
    return responseError(context, 'AUTH_INVALID_REQUEST', 400);
  }

  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const organizationId = typeof body.organizationId === 'string' ? body.organizationId.trim() : undefined;
  if (!username || !password || username.length > 255 || password.length > 1024) {
    return responseError(context, 'AUTH_INVALID_REQUEST', 400);
  }

  const user = await findUserForLogin(context.env.DB, username, organizationId);
  const passwordValid = user ? await verifyPassword(password, user.passwordHash) : false;
  if (!user || !passwordValid || user.status !== 'active' || user.organizationStatus !== 'active') {
    const disabled = Boolean(
      user && passwordValid && (user.status !== 'active' || user.organizationStatus !== 'active'),
    );
    logAuthEvent('auth.login.failure', {
      requestId: context.get('requestId'),
      userId: disabled ? user?.id : undefined,
      organizationId: disabled ? user?.organizationId : undefined,
      reason: disabled ? 'disabled_user' : 'invalid_credentials',
    });
    return responseError(context, 'AUTH_INVALID_CREDENTIALS', 401);
  }

  const session = await createSession(context.env.DB, user);
  const now = new Date().toISOString();
  await context.env.DB
    .prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?')
    .bind(now, now, user.id)
    .run();
  writeSessionCookie(context, session.token);
  logAuthEvent('auth.login.success', {
    requestId: context.get('requestId'),
    userId: user.id,
    organizationId: user.organizationId,
  });

  return context.json({
    code: 'OK',
    data: {
      user: {
        id: user.id,
        organizationId: user.organizationId,
        username: user.username,
        email: user.email,
        displayName: user.displayName,
        status: user.status,
        organizationName: user.organizationName,
        roles: user.roles,
      },
      expiresAt: session.expiresAt,
    },
    requestId: context.get('requestId'),
  });
});

app.post('/api/auth/logout', async (context) => {
  let revoked = false;
  if (context.env.DB) {
    const token = readSessionCookie(context);
    if (token) revoked = await revokeSession(context.env.DB, token);
  }
  clearSessionCookie(context);
  if (revoked) {
    logAuthEvent('auth.session.revoked', { requestId: context.get('requestId') });
  }
  logAuthEvent('auth.logout', { requestId: context.get('requestId'), revoked });
  return context.json({ code: 'OK', data: null, requestId: context.get('requestId') });
});

app.get('/api/auth/me', async (context) => {
  const token = readSessionCookie(context);
  if (!context.env.DB) {
    logAuthEvent('auth.me.unauthorized', { requestId: context.get('requestId'), reason: 'database_unavailable' });
    return responseError(context, 'DATABASE_UNAVAILABLE', 503);
  }
  if (!token) {
    logAuthEvent('auth.me.unauthorized', { requestId: context.get('requestId'), reason: 'missing_session' });
    return responseError(context, 'AUTH_REQUIRED', 401);
  }

  const resolved = await resolveSession(context.env.DB, token);
  if (resolved.status !== 'valid') {
    if (resolved.status === 'expired') {
      logAuthEvent('auth.session.expired', { requestId: context.get('requestId') });
    } else if (resolved.status === 'revoked') {
      logAuthEvent('auth.session.revoked', { requestId: context.get('requestId'), detected: true });
    }
    logAuthEvent('auth.me.unauthorized', {
      requestId: context.get('requestId'),
      reason: `${resolved.status}_session`,
    });
    clearSessionCookie(context);
    return responseError(context, 'AUTH_REQUIRED', 401);
  }

  return context.json({
    code: 'OK',
    data: { user: resolved.session.user, expiresAt: resolved.session.expiresAt },
    requestId: context.get('requestId'),
  });
});

app.notFound((context) => {
  return context.json(
    {
      code: 'NOT_FOUND',
      data: null,
      requestId: context.get('requestId'),
    },
    404,
  );
});

app.onError((error, context) => {
  console.error('Unhandled API error', error);

  return context.json(
    {
      code: 'INTERNAL_ERROR',
      data: null,
      requestId: context.get('requestId'),
    },
    500,
  );
});

export default app;
