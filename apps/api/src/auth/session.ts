import type { D1Database } from '@cloudflare/workers-types';
import type { AuthSession, AuthUser } from './types';

export const SESSION_COOKIE_NAME = 'longdao_session';
export const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const LAST_SEEN_UPDATE_INTERVAL_MS = 5 * 60 * 1000;

export type SessionResolution =
  | { status: 'valid'; session: AuthSession }
  | { status: 'invalid' | 'expired' | 'revoked' | 'disabled' };

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

async function hashToken(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return bytesToBase64Url(new Uint8Array(bytes));
}

export async function createSession(
  database: D1Database,
  user: Pick<AuthUser, 'id' | 'organizationId'>,
  ttlSeconds = DEFAULT_SESSION_TTL_SECONDS,
): Promise<{ token: string; sessionId: string; expiresAt: string }> {
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const sessionHash = await hashToken(token);

  await database
    .prepare(
      `INSERT INTO sessions (id, user_id, organization_id, session_hash, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(sessionId, user.id, user.organizationId, sessionHash, expiresAt)
    .run();

  return { token, sessionId, expiresAt };
}

export async function resolveSession(database: D1Database, token: string): Promise<SessionResolution> {
  if (!token || token.length > 512) return { status: 'invalid' };
  const sessionHash = await hashToken(token);
  const row = await database
    .prepare(
      `SELECT
         s.id AS session_id,
         s.expires_at,
         s.revoked_at,
         s.last_seen_at,
         u.id AS user_id,
         u.organization_id,
         u.username,
         u.email,
         u.display_name,
         u.status AS user_status,
         o.name AS organization_name,
         o.status AS organization_status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN organizations o ON o.id = s.organization_id
       WHERE s.session_hash = ?
       LIMIT 1`,
    )
    .bind(sessionHash)
    .first<{
      session_id: string;
      expires_at: string;
      revoked_at: string | null;
      last_seen_at: string;
      user_id: string;
      organization_id: string;
      username: string;
      email: string | null;
      display_name: string;
      user_status: AuthUser['status'];
      organization_name: string;
      organization_status: string;
    }>();

  if (!row) return { status: 'invalid' };
  if (row.revoked_at) return { status: 'revoked' };
  if (!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now()) {
    return { status: 'expired' };
  }
  if (row.user_status !== 'active' || row.organization_status !== 'active') {
    return { status: 'disabled' };
  }

  const roleRows = await database
    .prepare(
      `SELECT r.code
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ? AND ur.organization_id = ?
       ORDER BY r.code`,
    )
    .bind(row.user_id, row.organization_id)
    .all<{ code: string }>();

  if (Date.parse(row.last_seen_at) <= Date.now() - LAST_SEEN_UPDATE_INTERVAL_MS) {
    await database
      .prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), row.session_id)
      .run();
  }

  const user: AuthUser = {
    id: row.user_id,
    organizationId: row.organization_id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    status: row.user_status,
    organizationName: row.organization_name,
    roles: roleRows.results.map((role) => role.code),
  };

  return {
    status: 'valid',
    session: { id: row.session_id, user, expiresAt: row.expires_at },
  };
}

export async function revokeSession(database: D1Database, token: string): Promise<boolean> {
  if (!token || token.length > 512) return false;
  const sessionHash = await hashToken(token);
  const result = await database
    .prepare(
      `UPDATE sessions
       SET revoked_at = ?
       WHERE session_hash = ? AND revoked_at IS NULL`,
    )
    .bind(new Date().toISOString(), sessionHash)
    .run();
  return (result.meta.changes ?? 0) > 0;
}
