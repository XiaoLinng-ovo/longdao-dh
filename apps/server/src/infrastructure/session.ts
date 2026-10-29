import { createHash, randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { query } from './postgres.js';

export type SessionUser = { id: string; email: string; displayName: string; workspaceId: string | null; role: string | null; status: string; canUsePlatform: boolean; canGenerateVideo: boolean; videoGenerationLimit: number | null; videoGenerationUsed: number };

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export const SESSION_COOKIE = 'ld_session';
export const CSRF_COOKIE = 'ld_csrf';
export const CSRF_HEADER = 'x-csrf-token';

export function readCookie(request: FastifyRequest, name: string) {
  const cookieHeader = request.headers.cookie ?? '';
  const entry = cookieHeader.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  try { return entry ? decodeURIComponent(entry.slice(name.length + 1)) : undefined; } catch { return undefined; }
}

export function issueCsrfToken() {
  return randomBytes(32).toString('base64url');
}

export function hasSessionCookie(request: FastifyRequest) {
  return Boolean(readCookie(request, SESSION_COOKIE));
}

export function readCsrfCookie(request: FastifyRequest) {
  return readCookie(request, CSRF_COOKIE);
}

export function readSessionToken(request: FastifyRequest) {
  return readCookie(request, SESSION_COOKIE) ?? (typeof request.headers.authorization === 'string' && request.headers.authorization.startsWith('Bearer ')
    ? request.headers.authorization.slice(7)
    : undefined);
}

export async function getSessionUser(request: FastifyRequest): Promise<SessionUser | null> {
  const token = readSessionToken(request);
  if (!token) return null;
  const result = await query<SessionUser>(
    `SELECT u.id, u.email, u.display_name AS "displayName", m.workspace_id AS "workspaceId", m.role,
            COALESCE(p.status, 'active') AS status,
            COALESCE(p.can_use_platform, true) AS "canUsePlatform",
            COALESCE(p.can_generate_video, true) AS "canGenerateVideo",
            p.video_generation_limit AS "videoGenerationLimit",
            COALESCE(p.video_generation_used, 0) AS "videoGenerationUsed"
       FROM sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN memberships m ON m.user_id = s.user_id AND m.workspace_id = s.workspace_id
       LEFT JOIN user_access_policies p ON p.user_id = u.id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [hashToken(token)],
  );
  const user = result?.rows[0];
  return user && user.status === 'active' && user.canUsePlatform ? user : null;
}

export async function createSession(userId: string, workspaceId: string | null) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7);
  await query(
    `INSERT INTO sessions (user_id, workspace_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)`,
    [userId, workspaceId, hashToken(token), expiresAt],
  );
  return { token, expiresAt };
}

export async function updateSessionWorkspace(request: FastifyRequest, workspaceId: string) {
  const token = readSessionToken(request);
  if (token) {
    await query(`UPDATE sessions SET workspace_id = $2 WHERE token_hash = $1 AND revoked_at IS NULL`, [hashToken(token), workspaceId]);
  }
}

export async function revokeSession(request: FastifyRequest) {
  const token = readSessionToken(request);
  if (token) await query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1', [hashToken(token)]);
}

