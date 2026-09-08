import type { D1Database } from '@cloudflare/workers-types';
import type { AuthSession, AuthUser } from './types';
import {
  getDefaultWorkspace,
  type Workspace,
} from '../workspace/service';
import type { WorkspaceType } from '@longdao/domain';
import { getEffectivePermissions } from './authorization';

export { AuthorizationError, getEffectivePermissions, hasPermission, requirePermission, requireScope } from './authorization';

export type AuthContextMembership =
  | {
      type: 'company';
      id: string;
      userId: string;
      companyId: string;
      status: 'active';
    }
  | {
      type: 'group';
      id: string;
      userId: string;
      groupId: string;
      status: 'active';
    };

export type AuthContextRole = {
  id: string;
  code: string;
  name: string;
  scope: 'platform' | 'organization' | 'group' | 'company' | 'project';
  status: 'active';
  isSystem: boolean;
  groupId: string | null;
  companyId: string | null;
  projectId: string | null;
};

export type AuthContextPermission = {
  id: string;
  code: string;
  name: string;
  resource: string;
  action: string;
};

export type AuthContext = {
  user: AuthUser;
  session: Pick<AuthSession, 'id' | 'expiresAt'>;
  activeWorkspace: Workspace | null;
  membership: AuthContextMembership | null;
  roles: AuthContextRole[];
  permissions: AuthContextPermission[];
  scope: WorkspaceType | null;
};

type MembershipRow = {
  id: string;
  user_id: string;
  company_id?: string;
  group_id?: string;
  status: 'active';
};

type RoleRow = {
  id: string;
  code: string;
  name: string;
  scope: AuthContextRole['scope'];
  status: 'active';
  is_system: number;
  group_id: string | null;
  company_id: string | null;
  project_id: string | null;
};

function toRole(row: RoleRow): AuthContextRole {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    scope: row.scope,
    status: row.status,
    isSystem: Boolean(row.is_system),
    groupId: row.group_id,
    companyId: row.company_id,
    projectId: row.project_id,
  };
}

async function loadMembership(
  database: D1Database,
  userId: string,
  workspace: Workspace,
): Promise<AuthContextMembership | null> {
  if (workspace.type === 'company' || workspace.type === 'project') {
    if (!workspace.membershipId || !workspace.company) return null;
    const row = await database
      .prepare(
        `SELECT id, user_id, company_id, status
         FROM user_company_memberships
         WHERE id = ? AND user_id = ? AND company_id = ? AND status = 'active'
         LIMIT 1`,
      )
      .bind(workspace.membershipId, userId, workspace.company.id)
      .first<MembershipRow>();
    return row?.company_id
      ? { type: 'company', id: row.id, userId: row.user_id, companyId: row.company_id, status: 'active' }
      : null;
  }

  if (workspace.type === 'group') {
    if (!workspace.group) return null;
    const row = await database
      .prepare(
        `SELECT id, user_id, group_id, status
         FROM user_group_memberships
         WHERE user_id = ? AND group_id = ? AND status = 'active'
         ORDER BY created_at, id
         LIMIT 1`,
      )
      .bind(userId, workspace.group.id)
      .first<MembershipRow>();
    return row?.group_id
      ? { type: 'group', id: row.id, userId: row.user_id, groupId: row.group_id, status: 'active' }
      : null;
  }

  return null;
}

async function loadRoles(
  database: D1Database,
  userId: string,
  workspace: Workspace,
  membership: AuthContextMembership,
): Promise<AuthContextRole[]> {
  let rows: { results: RoleRow[] };

  if (workspace.type === 'company' && membership.type === 'company') {
    rows = await database
      .prepare(
        `SELECT DISTINCT r.id, r.code, r.name, r.scope, r.status, r.is_system,
                r.group_id, r.company_id, r.project_id
         FROM membership_roles mr
         JOIN roles r ON r.id = mr.role_id
         WHERE mr.membership_id = ?
           AND mr.project_id IS NULL
           AND r.status = 'active'
           AND r.scope = 'company'
           AND r.company_id = ?
           AND r.group_id IS NULL
           AND r.project_id IS NULL
         ORDER BY r.code, r.id`,
      )
      .bind(membership.id, membership.companyId)
      .all<RoleRow>();
  } else if (workspace.type === 'project' && membership.type === 'company' && workspace.project) {
    rows = await database
      .prepare(
        `SELECT DISTINCT r.id, r.code, r.name, r.scope, r.status, r.is_system,
                r.group_id, r.company_id, r.project_id
         FROM membership_roles mr
         JOIN roles r ON r.id = mr.role_id
         JOIN projects p ON p.id = mr.project_id
         WHERE mr.membership_id = ?
           AND mr.project_id = ?
           AND p.company_id = ?
           AND r.status = 'active'
           AND r.scope = 'project'
           AND r.company_id = ?
           AND r.project_id = ?
           AND r.group_id IS NULL
         ORDER BY r.code, r.id`,
      )
      .bind(membership.id, workspace.project.id, membership.companyId, membership.companyId, workspace.project.id)
      .all<RoleRow>();
  } else if (workspace.type === 'group' && membership.type === 'group') {
    rows = await database
      .prepare(
        `SELECT DISTINCT r.id, r.code, r.name, r.scope, r.status, r.is_system,
                r.group_id, r.company_id, r.project_id
         FROM group_membership_roles gmr
         JOIN roles r ON r.id = gmr.role_id
         WHERE gmr.group_membership_id = ?
           AND r.status = 'active'
           AND r.scope = 'group'
           AND r.group_id = ?
           AND r.company_id IS NULL
           AND r.project_id IS NULL
         ORDER BY r.code, r.id`,
      )
      .bind(membership.id, membership.groupId)
      .all<RoleRow>();
  } else {
    return [];
  }

  return rows.results.map(toRole);
}

async function loadPlatformRoles(database: D1Database, userId: string, organizationId: string): Promise<AuthContextRole[]> {
  const rows = await database
    .prepare(
      `SELECT DISTINCT r.id, r.code, r.name, r.scope, r.status, r.is_system,
              r.group_id, r.company_id, r.project_id
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ?
         AND ur.organization_id = ?
         AND r.status = 'active'
         AND r.scope = 'platform'
         AND r.group_id IS NULL
         AND r.company_id IS NULL
         AND r.project_id IS NULL
       ORDER BY r.code, r.id`,
    )
    .bind(userId, organizationId)
    .all<RoleRow>();
  return rows.results.map(toRole);
}

async function loadPermissions(
  database: D1Database,
  roles: AuthContextRole[],
): Promise<AuthContextPermission[]> {
  if (roles.length === 0) return [];
  const placeholders = roles.map(() => '?').join(', ');
  const rows = await database
    .prepare(
      `SELECT DISTINCT p.id, p.code, p.name, p.resource, p.action
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id IN (${placeholders})
       ORDER BY p.code, p.id`,
    )
    .bind(...roles.map((role) => role.id))
    .all<AuthContextPermission>();
  return rows.results;
}

export async function buildAuthContext(database: D1Database, session: AuthSession): Promise<AuthContext> {
  const activeWorkspace = await getDefaultWorkspace(database, session.user.id, session.id);
  if (!activeWorkspace) {
    return {
      user: session.user,
      session: { id: session.id, expiresAt: session.expiresAt },
      activeWorkspace: null,
      membership: null,
      roles: [],
      permissions: [],
      scope: null,
    };
  }

  const membership = await loadMembership(database, session.user.id, activeWorkspace);
  if (!membership) {
    return {
      user: session.user,
      session: { id: session.id, expiresAt: session.expiresAt },
      activeWorkspace: null,
      membership: null,
      roles: [],
      permissions: [],
      scope: null,
    };
  }

  const roles = activeWorkspace.type === 'platform'
    ? await loadPlatformRoles(database, session.user.id, session.user.organizationId)
    : await loadRoles(database, session.user.id, activeWorkspace, membership);
  const contextWithoutPermissions: AuthContext = {
    user: session.user,
    session: { id: session.id, expiresAt: session.expiresAt },
    activeWorkspace,
    membership,
    roles,
    permissions: await loadPermissions(database, roles),
    scope: activeWorkspace.type,
  };

  return {
    ...contextWithoutPermissions,
    permissions: getEffectivePermissions(contextWithoutPermissions),
  };
}
