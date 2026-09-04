import type { D1Database } from '@cloudflare/workers-types';
import type { AuthUser } from './types';

export type LoginUserRecord = AuthUser & {
  passwordHash: string;
  organizationStatus: string;
};

export async function findUserForLogin(
  database: D1Database,
  username: string,
  organizationId?: string,
): Promise<LoginUserRecord | null> {
  const query = organizationId
    ? `SELECT u.id, u.organization_id, u.username, u.email, u.password_hash,
              u.display_name, u.status, o.name AS organization_name, o.status AS organization_status
       FROM users u JOIN organizations o ON o.id = u.organization_id
       WHERE u.username = ? AND u.organization_id = ? LIMIT 1`
    : `SELECT u.id, u.organization_id, u.username, u.email, u.password_hash,
              u.display_name, u.status, o.name AS organization_name, o.status AS organization_status
       FROM users u JOIN organizations o ON o.id = u.organization_id
       WHERE u.username = ? LIMIT 2`;
  const statement = organizationId
    ? database.prepare(query).bind(username, organizationId)
    : database.prepare(query).bind(username);
  const rows = await statement.all<{
    id: string;
    organization_id: string;
    username: string;
    email: string | null;
    password_hash: string;
    display_name: string;
    status: AuthUser['status'];
    organization_name: string;
    organization_status: string;
  }>();

  if (rows.results.length !== 1) return null;
  const row = rows.results[0];
  const roles = await database
    .prepare(
      `SELECT r.code
       FROM user_roles ur JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ? AND ur.organization_id = ?
       ORDER BY r.code`,
    )
    .bind(row.id, row.organization_id)
    .all<{ code: string }>();

  return {
    id: row.id,
    organizationId: row.organization_id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    status: row.status,
    organizationName: row.organization_name,
    organizationStatus: row.organization_status,
    roles: roles.results.map((role) => role.code),
    passwordHash: row.password_hash,
  };
}
