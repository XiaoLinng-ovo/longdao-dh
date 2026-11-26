import { createHash, randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { query, withTransaction } from './postgres.js';
import { HttpError } from './http.js';
import { assertClosureLedgerAccess } from './account-closure-access.js';

export type SessionUser = { id: string; email: string; displayName: string; workspaceId: string | null; organizationId: string | null; organizationName: string | null; organizationStatus: string | null; membershipStatus: string | null; membershipRole: string | null; isPlatformAdmin: boolean; role: string | null; status: string; canUsePlatform: boolean; canGenerateVideo: boolean; videoGenerationLimit: number | null; videoGenerationUsed: number };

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
    `SELECT u.id, u.email, u.display_name AS "displayName", s.workspace_id AS "workspaceId",
            CASE WHEN pa.user_id IS NOT NULL THEN 'platform_admin' WHEN m.role='platform_admin' THEN NULL ELSE m.role END AS role,
            pa.user_id IS NOT NULL AS "isPlatformAdmin", o.id AS "organizationId", o.name AS "organizationName",
            o.status AS "organizationStatus", m.status AS "membershipStatus", m.role AS "membershipRole",
            COALESCE(p.status, 'active') AS status,
            COALESCE(p.can_use_platform, true) AS "canUsePlatform",
            COALESCE(p.can_generate_video, true) AS "canGenerateVideo",
            p.video_generation_limit AS "videoGenerationLimit",
            COALESCE(p.video_generation_used, 0) AS "videoGenerationUsed"
       FROM sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN memberships m ON m.user_id = s.user_id AND m.workspace_id = s.workspace_id
       LEFT JOIN platform_administrators pa ON pa.user_id=u.id
       LEFT JOIN workspaces w ON w.id=s.workspace_id
       LEFT JOIN organizations o ON o.id=w.organization_id
       LEFT JOIN user_access_policies p ON p.user_id = u.id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.lifecycle_status='active'`,
    [hashToken(token)],
  );
  const user = result?.rows[0];
  if (!user || user.status !== 'active' || !user.canUsePlatform) return null;
  await assertClosureLedgerAccess(user.id);
  const hasWorkspace = user.membershipStatus === 'active' && user.organizationStatus === 'active'
    && Boolean(user.membershipRole) && (user.membershipRole !== 'platform_admin' || user.isPlatformAdmin);
  if (hasWorkspace) return user;
  if (!user.isPlatformAdmin) {
    // Only genuinely unassigned accounts can hold an account-only session.
    if (user.workspaceId || (await query(
      "SELECT 1 FROM memberships WHERE user_id=$1 AND status<>'removed' LIMIT 1", [user.id],
    ))?.rowCount) return null;
  }
  // Platform governance survives without a tenant context, including stale legacy sessions.
  return { ...user, workspaceId: null, organizationId: null, organizationName: null,
    organizationStatus: null, membershipStatus: null, membershipRole: null };
}

export async function createSession(userId: string, workspaceId: string | null) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7);
  await withTransaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(86718672)');
    await assertClosureLedgerAccess(userId, client);
    const allowed = await client.query(
      `SELECT 1 FROM users u LEFT JOIN user_access_policies p ON p.user_id=u.id WHERE u.id=$1
        AND u.lifecycle_status='active' AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)
        AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
          JOIN organizations o ON o.id=w.organization_id WHERE m.user_id=u.id AND m.workspace_id=$2 AND m.status='active' AND o.status='active'))
        FOR UPDATE OF u`,[userId,workspaceId]);
    if (!allowed.rowCount) throw new HttpError(403,'ACCOUNT_UNAVAILABLE','账号或企业状态已变化，请重新登录');
    await client.query('INSERT INTO sessions(user_id,workspace_id,token_hash,expires_at) VALUES($1,$2,$3,$4)',[userId,workspaceId,hashToken(token),expiresAt]);
  });
  return { token, expiresAt };
}

export async function revokeSession(request: FastifyRequest) {
  const token = readSessionToken(request);
  if (token) await query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1', [hashToken(token)]);
}

