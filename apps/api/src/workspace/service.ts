import type { D1Database } from '@cloudflare/workers-types';
import type { Workspace as WorkspaceContract, WorkspaceType } from '@longdao/contracts';

export class WorkspaceAccessError extends Error {
  constructor(
    public readonly code: 'workspace_not_found' | 'platform_workspace_forbidden',
    message = code,
  ) {
    super(message);
    this.name = 'WorkspaceAccessError';
  }
}

export type Workspace = WorkspaceContract;

type WorkspaceRow = {
  workspace_type: WorkspaceType;
  workspace_id: string;
  workspace_name: string;
  workspace_code: string;
  group_id: string | null;
  group_name: string | null;
  group_code: string | null;
  company_id: string | null;
  company_name: string | null;
  company_code: string | null;
  project_id: string | null;
  project_name: string | null;
  project_code: string | null;
  membership_id: string | null;
};

type SessionWorkspaceRow = {
  active_workspace_type: WorkspaceType | null;
  active_group_id: string | null;
  active_company_id: string | null;
  active_membership_id: string | null;
  active_project_id: string | null;
};

function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    type: row.workspace_type,
    id: row.workspace_id,
    name: row.workspace_name,
    code: row.workspace_code,
    group: row.group_id && row.group_name && row.group_code
      ? { id: row.group_id, name: row.group_name, code: row.group_code }
      : null,
    company: row.company_id && row.company_name && row.company_code
      ? { id: row.company_id, name: row.company_name, code: row.company_code }
      : null,
    project: row.project_id && row.project_name && row.project_code
      ? { id: row.project_id, name: row.project_name, code: row.project_code }
      : null,
    membershipId: row.membership_id,
  };
}

const workspaceProjection = `
  SELECT
    'company' AS workspace_type,
    c.id AS workspace_id, c.name AS workspace_name, c.code AS workspace_code,
    g.id AS group_id, g.name AS group_name, g.code AS group_code,
    c.id AS company_id, c.name AS company_name, c.code AS company_code,
    NULL AS project_id, NULL AS project_name, NULL AS project_code,
    m.id AS membership_id
  FROM user_company_memberships m
  JOIN companies c ON c.id = m.company_id
  LEFT JOIN group_companies gc ON gc.company_id = c.id
  LEFT JOIN groups g ON g.id = gc.group_id
  WHERE m.user_id = ? AND m.status = 'active' AND c.status = 'active'

  UNION ALL

  SELECT
    'group' AS workspace_type,
    g.id AS workspace_id, g.name AS workspace_name, g.code AS workspace_code,
    g.id AS group_id, g.name AS group_name, g.code AS group_code,
    NULL AS company_id, NULL AS company_name, NULL AS company_code,
    NULL AS project_id, NULL AS project_name, NULL AS project_code,
    NULL AS membership_id
  FROM user_group_memberships gm
  JOIN groups g ON g.id = gm.group_id
  WHERE gm.user_id = ? AND gm.status = 'active' AND g.status = 'active'

  UNION ALL

  SELECT
    'project' AS workspace_type,
    p.id AS workspace_id, p.name AS workspace_name, p.code AS workspace_code,
    g.id AS group_id, g.name AS group_name, g.code AS group_code,
    c.id AS company_id, c.name AS company_name, c.code AS company_code,
    p.id AS project_id, p.name AS project_name, p.code AS project_code,
    m.id AS membership_id
  FROM user_company_memberships m
  JOIN companies c ON c.id = m.company_id
  JOIN projects p ON p.company_id = c.id
  LEFT JOIN group_companies gc ON gc.company_id = c.id
  LEFT JOIN groups g ON g.id = gc.group_id
  WHERE m.user_id = ? AND m.status = 'active'
    AND c.status = 'active' AND p.status = 'active'
`;

export async function listAccessibleWorkspaces(database: D1Database, userId: string): Promise<Workspace[]> {
  const result = await database
    .prepare(`SELECT * FROM (${workspaceProjection}) authorized_workspaces ORDER BY workspace_type, workspace_name, workspace_id`)
    .bind(userId, userId, userId)
    .all<WorkspaceRow>();
  return result.results.map(toWorkspace);
}

async function findAuthorizedWorkspace(
  database: D1Database,
  userId: string,
  type: WorkspaceType,
  id: string,
): Promise<Workspace | null> {
  if (type === 'platform') throw new WorkspaceAccessError('platform_workspace_forbidden');
  const result = await database
    .prepare(`SELECT * FROM (${workspaceProjection}) authorized_workspaces WHERE workspace_type = ? AND workspace_id = ? LIMIT 1`)
    .bind(userId, userId, userId, type, id)
    .first<WorkspaceRow>();
  return result ? toWorkspace(result) : null;
}

export async function requireAccessibleWorkspace(
  database: D1Database, userId: string, type: WorkspaceType, id: string,
): Promise<Workspace> {
  const workspace = await findAuthorizedWorkspace(database, userId, type, id);
  if (!workspace) throw new WorkspaceAccessError('workspace_not_found');
  return workspace;
}

async function readActiveWorkspace(database: D1Database, userId: string, sessionId: string): Promise<Workspace | null> {
  const row = await database
    .prepare(`SELECT active_workspace_type, active_group_id, active_company_id, active_membership_id, active_project_id
      FROM sessions WHERE id = ? AND user_id = ? AND revoked_at IS NULL LIMIT 1`)
    .bind(sessionId, userId)
    .first<SessionWorkspaceRow>();
  if (!row?.active_workspace_type) return null;
  const id = row.active_workspace_type === 'group' ? row.active_group_id
    : row.active_workspace_type === 'company' ? row.active_company_id : row.active_project_id;
  if (!id) return null;
  try { return await findAuthorizedWorkspace(database, userId, row.active_workspace_type, id); } catch { return null; }
}

export async function getDefaultWorkspace(database: D1Database, userId: string, sessionId: string): Promise<Workspace | null> {
  const active = await readActiveWorkspace(database, userId, sessionId);
  if (active) return active;
  const company = await database
    .prepare(`SELECT 'company' AS workspace_type, c.id AS workspace_id, c.name AS workspace_name, c.code AS workspace_code,
      g.id AS group_id, g.name AS group_name, g.code AS group_code, c.id AS company_id, c.name AS company_name, c.code AS company_code,
      NULL AS project_id, NULL AS project_name, NULL AS project_code, m.id AS membership_id
      FROM user_company_memberships m JOIN companies c ON c.id = m.company_id
      LEFT JOIN group_companies gc ON gc.company_id = c.id LEFT JOIN groups g ON g.id = gc.group_id
      WHERE m.user_id = ? AND m.status = 'active' AND c.status = 'active' ORDER BY m.created_at, m.id LIMIT 1`)
    .bind(userId).first<WorkspaceRow>();
  if (company) return toWorkspace(company);
  const group = await database
    .prepare(`SELECT 'group' AS workspace_type, g.id AS workspace_id, g.name AS workspace_name, g.code AS workspace_code,
      g.id AS group_id, g.name AS group_name, g.code AS group_code, NULL AS company_id, NULL AS company_name, NULL AS company_code,
      NULL AS project_id, NULL AS project_name, NULL AS project_code, NULL AS membership_id
      FROM user_group_memberships gm JOIN groups g ON g.id = gm.group_id
      WHERE gm.user_id = ? AND gm.status = 'active' AND g.status = 'active' ORDER BY gm.created_at, gm.id LIMIT 1`)
    .bind(userId).first<WorkspaceRow>();
  return group ? toWorkspace(group) : null;
}

export async function switchWorkspace(
  database: D1Database, userId: string, sessionId: string, type: WorkspaceType, id: string,
): Promise<Workspace> {
  const workspace = await requireAccessibleWorkspace(database, userId, type, id);
  const fields: (string | null)[] = workspace.type === 'group'
    ? [workspace.type, workspace.group?.id ?? null, null, null, null]
    : workspace.type === 'company'
      ? [workspace.type, null, workspace.company?.id ?? null, workspace.membershipId, null]
      : [workspace.type, null, workspace.company?.id ?? null, workspace.membershipId, workspace.project?.id ?? null];
  const result = await database
    .prepare(`UPDATE sessions SET active_workspace_type = ?, active_group_id = ?, active_company_id = ?,
      active_membership_id = ?, active_project_id = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`)
    .bind(...fields, sessionId, userId).run();
  if ((result.meta.changes ?? 0) !== 1) throw new WorkspaceAccessError('workspace_not_found');
  return workspace;
}
