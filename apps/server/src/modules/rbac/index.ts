import type { PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import {
  HttpError,
  workspaceUser,
  writerRoles,
  uuidSchema,
  pageProperties,
  pageResult,
  audit,
} from '../../infrastructure/http.js';
import { ok } from '../../types.js';

const roleFields = `id, code, name, scope, status, is_system AS "isSystem",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

const roleBindingFields = `rb.id, rb.workspace_id AS "workspaceId",
  rb.membership_id AS "membershipId", m.user_id AS "userId",
  u.email AS "userEmail", u.display_name AS "userDisplayName",
  rb.role_id AS "roleId", r.code AS "roleCode", r.name AS "roleName",
  r.scope AS "roleScope", rb.resource, rb.resource_id AS "resourceId",
  rb.actions, rb.expires_at AS "expiresAt", rb.created_at AS "createdAt",
  rb.updated_at AS "updatedAt"`;

const auditFields = `id, workspace_id AS "workspaceId",
  actor_user_id AS "actorUserId", action, resource_type AS "resourceType",
  resource_id AS "resourceId", request_id AS "requestId", result,
  details, created_at AS "createdAt"`;

type RoleRecord = {
  id: string;
  code: string;
  name: string;
  scope: 'platform' | 'workspace' | 'brand' | 'resource';
  status: 'active' | 'disabled' | 'archived';
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
};

type RoleBindingRecord = {
  id: string;
  workspaceId: string;
  membershipId: string;
  userId: string;
  userEmail: string;
  userDisplayName: string;
  roleId: string;
  roleCode: string;
  roleName: string;
  roleScope: string;
  resource: string | null;
  resourceId: string | null;
  actions: string[];
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type AuditLogRecord = {
  id: string;
  workspaceId: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  result: 'success' | 'failure' | 'denied';
  details: Record<string, unknown>;
  createdAt: string;
};

const roleScopeValues = ['platform', 'workspace', 'brand', 'resource'] as const;
const roleStatusValues = ['active', 'disabled', 'archived'] as const;

const roleCreateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'name'],
  properties: {
    code: { type: 'string', minLength: 1, maxLength: 120, pattern: '^[a-z][a-z0-9_.:-]*$' },
    name: { type: 'string', minLength: 1, maxLength: 160 },
    scope: { type: 'string', enum: [...roleScopeValues] },
    status: { type: 'string', enum: [...roleStatusValues] },
    isSystem: { type: 'boolean' },
  },
};

const roleBindingCreateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['workspaceId', 'membershipId', 'roleId'],
  properties: {
    workspaceId: uuidSchema,
    membershipId: uuidSchema,
    roleId: uuidSchema,
    resource: { type: 'string', minLength: 1, maxLength: 80 },
    resourceId: uuidSchema,
    actions: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 120 } },
    expiresAt: { type: 'string', format: 'date-time' },
  },
};

const auditQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...pageProperties,
    action: { type: 'string', minLength: 1, maxLength: 120 },
    resourceType: { type: 'string', minLength: 1, maxLength: 80 },
    actorUserId: uuidSchema,
  },
};

type CreateRoleBody = {
  code: string;
  name: string;
  scope?: (typeof roleScopeValues)[number];
  status?: (typeof roleStatusValues)[number];
  isSystem?: boolean;
};

type CreateRoleBindingBody = {
  workspaceId: string;
  membershipId: string;
  roleId: string;
  resource?: string;
  resourceId?: string;
  actions?: string[];
  expiresAt?: string;
};

type AuditQuery = {
  page?: number;
  pageSize?: number;
  action?: string;
  resourceType?: string;
  actorUserId?: string;
};

async function getRoleBinding(client: PoolClient, id: string, workspaceId: string) {
  const result = await client.query<RoleBindingRecord>(
    `SELECT ${roleBindingFields}
       FROM role_bindings rb
       JOIN memberships m ON m.id = rb.membership_id
       JOIN users u ON u.id = m.user_id
       JOIN roles r ON r.id = rb.role_id
      WHERE rb.id = $1 AND rb.workspace_id = $2`,
    [id, workspaceId],
  );
  return result.rows[0];
}

export async function registerRbacRoutes(app: FastifyInstance) {
  app.get('/api/v1/roles', async (request) => {
    await workspaceUser(request, ['platform_admin']);
    const result = await query<RoleRecord>(
      `SELECT ${roleFields} FROM roles ORDER BY code ASC`,
    );
    return ok(request, { items: result?.rows ?? [] });
  });

  app.post<{ Body: CreateRoleBody }>('/api/v1/roles', { schema: { body: roleCreateSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, ['platform_admin']);
    const body = request.body;
    if (body.code.trim().toLowerCase() === 'creator') throw new HttpError(400, 'ROLE_RETIRED');
    const role = await withTransaction(async (client) => {
      const existing = await client.query('SELECT 1 FROM roles WHERE code = $1', [body.code.trim().toLowerCase()]);
      if (existing.rowCount) throw new HttpError(409, 'ROLE_CODE_EXISTS');
      const result = await client.query<RoleRecord>(
        `INSERT INTO roles (code, name, scope, status, is_system)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${roleFields}`,
        [
          body.code.trim().toLowerCase(),
          body.name.trim(),
          body.scope ?? 'workspace',
          body.status ?? 'active',
          body.isSystem ?? false,
        ],
      );
      const created = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'role.create', 'role', created.id, request.requestId);
      return created;
    });
    reply.code(201);
    return ok(request, role);
  });

  app.get('/api/v1/role-bindings', async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const result = await query<RoleBindingRecord>(
      `SELECT ${roleBindingFields}
         FROM role_bindings rb
         JOIN memberships m ON m.id = rb.membership_id
         JOIN users u ON u.id = m.user_id
         JOIN roles r ON r.id = rb.role_id
        WHERE rb.workspace_id = $1
        ORDER BY rb.created_at DESC, rb.id DESC`,
      [user.workspaceId],
    );
    return ok(request, { items: result?.rows ?? [] });
  });

  app.post<{ Body: CreateRoleBindingBody }>('/api/v1/role-bindings', { schema: { body: roleBindingCreateSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, ['platform_admin']);
    const body = request.body;
    if (body.workspaceId !== user.workspaceId) throw new HttpError(403, 'CROSS_ENTERPRISE_ACCESS_DENIED');
    const binding = await withTransaction(async (client) => {
      const workspace = await client.query(
        `SELECT 1 FROM workspaces WHERE id = $1 FOR SHARE`,
        [body.workspaceId],
      );
      if (!workspace.rowCount) throw new HttpError(404, 'WORKSPACE_NOT_FOUND');

      const membership = await client.query(
        `SELECT id FROM memberships WHERE id = $1 AND workspace_id = $2 FOR SHARE`,
        [body.membershipId, body.workspaceId],
      );
      if (!membership.rowCount) throw new HttpError(404, 'MEMBERSHIP_NOT_FOUND');

      const role = await client.query<{ scope: RoleRecord['scope']; status: RoleRecord['status'] }>(
        `SELECT scope, status FROM roles WHERE id = $1 FOR SHARE`,
        [body.roleId],
      );
      const roleRow = role.rows[0];
      if (!roleRow) throw new HttpError(404, 'ROLE_NOT_FOUND');
      if (roleRow.status !== 'active') throw new HttpError(409, 'ROLE_NOT_ACTIVE');
      if (roleRow.scope === 'platform') throw new HttpError(400, 'INVALID_ROLE_SCOPE', 'platform roles cannot be bound to a workspace');

      const resource = roleRow.scope === 'workspace' ? null : body.resource?.trim() || null;
      const resourceId = roleRow.scope === 'workspace' ? null : body.resourceId ?? null;
      if (roleRow.scope !== 'workspace' && (!resource || !resourceId)) {
        throw new HttpError(400, 'INVALID_ROLE_SCOPE', `${roleRow.scope} role requires resource and resourceId`);
      }

      const duplicate = await client.query(
        `SELECT 1 FROM role_bindings
          WHERE workspace_id = $1 AND membership_id = $2 AND role_id = $3
            AND resource IS NOT DISTINCT FROM $4
            AND resource_id IS NOT DISTINCT FROM $5`,
        [body.workspaceId, body.membershipId, body.roleId, resource ?? null, resourceId ?? null],
      );
      if (duplicate.rowCount) throw new HttpError(409, 'ROLE_BINDING_EXISTS');

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO role_bindings
           (workspace_id, membership_id, role_id, resource, resource_id, actions, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [body.workspaceId, body.membershipId, body.roleId, resource, resourceId, body.actions ?? [], body.expiresAt ?? null],
      );
      await audit(client, body.workspaceId, user.id, 'role_binding.create', 'role_binding', inserted.rows[0].id, request.requestId);
      return getRoleBinding(client, inserted.rows[0].id, body.workspaceId);
    });
    reply.code(201);
    return ok(request, binding);
  });

  app.get<{ Querystring: AuditQuery }>('/api/v1/audit-logs', { schema: { querystring: auditQuerySchema } }, async (request) => {
    const user = await workspaceUser(request, ['platform_admin']);
    const { action, resourceType, actorUserId } = request.query;
    const page = Number(request.query.page ?? 1);
    const pageSize = Number(request.query.pageSize ?? 20);
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, action ?? null, resourceType ?? null, actorUserId ?? null];
      const where = `FROM audit_logs WHERE workspace_id = $1
        AND ($2::text IS NULL OR action = $2)
        AND ($3::text IS NULL OR resource_type = $3)
        AND ($4::uuid IS NULL OR actor_user_id = $4)`;
      const count = await client.query(`SELECT count(*) ${where}`, values);
      const rows = await client.query<AuditLogRecord>(
        `SELECT ${auditFields} ${where} ORDER BY created_at DESC, id DESC LIMIT $5 OFFSET $6`,
        [...values, pageSize, (page - 1) * pageSize],
      );
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });
}
