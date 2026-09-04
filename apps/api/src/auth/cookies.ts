import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Context } from 'hono';
import { DEFAULT_SESSION_TTL_SECONDS, SESSION_COOKIE_NAME } from './session';

export function readSessionCookie(context: Context): string | undefined {
  return getCookie(context, SESSION_COOKIE_NAME);
}

function shouldUseSecureCookie(context: Context): boolean {
  const url = new URL(context.req.url);
  return url.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
}

export function writeSessionCookie(context: Context, token: string): void {
  setCookie(context, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(context),
    sameSite: 'Lax',
    path: '/',
    maxAge: DEFAULT_SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(context: Context): void {
  deleteCookie(context, SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: shouldUseSecureCookie(context),
    sameSite: 'Lax',
    path: '/',
  });
}
