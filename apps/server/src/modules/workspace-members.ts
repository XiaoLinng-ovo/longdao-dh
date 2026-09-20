import type { PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, uuidSchema, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';

const membershipRoles = ['brand_operator', 'creator', 'reviewer', 'agency_operator', 'platform_admin'] as const;
type MembershipRole = (typeof membershipRoles)[number];

const membershipFields = `m.id,
  m.user_id AS "userId",
  u.email AS "userEmail",
  u.display_name AS "userDisplayName",
  m.workspace_id AS "workspaceId",
  m.role,
  m.created_at AS "createdAt"`;

type MembershipRecord = {
  id: string;
  userId: string;
  userEmail: string;
  userDisplayName: string;
  workspaceId: string;
  role: string;
  createdAt: string;
};

const idParamsSchema = { type: 'object', required: ['id'], properties: { id: uuidSchema }, additionalProperties: false };
const memberParamsSchema = { type: 'object', required: ['id', 'membershipId'], properties: { id: uuidSchema, membershipId: uuidSchema }, additionalProperties: false };

function isValidRole(role: string | undefined): role is MembershipRole {
  return typeof role === 'string' && (membershipRoles as readonly string[]).includes(role);
}

async function getMembership(client: PoolClient, id: string, workspaceId: string) {
  const result = await client.query<MembershipRecord>(
    `SELECT ${membershipFields}
       FROM memberships m
       JOIN users u ON u.id = m.user_id
      WHERE m.id = $1 AND m.workspace_id = $2`,
    [id, workspaceId],
  );
  return result.rows[0] as MembershipRecord | undefined;
}

async function countPlatformAdmins(client: PoolClient, workspaceId: string) {
  const result = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM memberships
      WHERE workspace_id = $1 AND role = 'platform_admin'`,
    [workspaceId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function registerWorkspaceMemberRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>(
    '/api/v1/workspaces/:id/members',
    { schema: { params: idParamsSchema } },
    async (request) => {
      await workspaceUser(request, ['platform_admin', 'agency_operator']);
      const result = await query<MembershipRecord>(
        `SELECT ${membershipFields}
           FROM memberships m
           JOIN users u ON u.id = m.user_id
          WHERE m.workspace_id = $1
          ORDER BY m.created_at ASC, m.id ASC`,
        [request.params.id],
      );
      return ok(request, { items: result?.rows ?? [] });
    },
  );

  app.post<{ Params: { id: string }; Body: { email?: string; role?: string } }>(
    '/api/v1/workspaces/:id/members',
    {
      schema: {
        params: idParamsSchema,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['email', 'role'],
          properties: {
            email: { type: 'string', format: 'email', minLength: 3, maxLength: 254 },
            role: { type: 'string', enum: [...membershipRoles] },
          },
        },
      },
    },
    async (request, reply) => {
      const user = await workspaceUser(request, ['platform_admin']);
      const workspaceId = request.params.id;
      const email = (request.body.email ?? '').trim().toLowerCase();
      const role = request.body.role;
      if (!email || !isValidRole(role)) throw new HttpError(400, 'INVALID_MEMBERSHIP_REQUEST', 'email and a valid role are required');
      if (role === 'platform_admin' && user.role !== 'platform_admin') throw new HttpError(403, 'FORBIDDEN', 'Only platform administrators can grant the platform_admin role.');

      const member = await withTransaction(async (client) => {
        const workspace = await client.query(`SELECT 1 FROM workspaces WHERE id = $1 FOR SHARE`, [workspaceId]);
        if (!workspace.rowCount) throw new HttpError(404, 'WORKSPACE_NOT_FOUND');

        const found = await client.query<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1`, [email]);
        let userId = found.rows[0]?.id;
        if (!userId) {
          const displayName = email.split('@')[0] || email;
          const created = await client.query<{ id: string }>(
            `INSERT INTO users (id, email, display_name) VALUES (gen_random_uuid(), $1, $2) RETURNING id`,
            [email, displayName],
          );
          userId = created.rows[0].id;
        }

        const existing = await client.query(`SELECT 1 FROM memberships WHERE user_id = $1 AND workspace_id = $2`, [userId, workspaceId]);
        if (existing.rowCount) throw new HttpError(409, 'MEMBERSHIP_EXISTS', 'The user is already a member of this Workspace.');

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1, $2, $3) RETURNING id`,
          [userId, workspaceId, role],
        );

        await audit(client, workspaceId, user.id, 'membership.create', 'membership', inserted.rows[0].id, request.requestId);
        const created = await getMembership(client, inserted.rows[0].id, workspaceId);
        if (!created) throw new HttpError(500, 'MEMBERSHIP_CREATE_FAILED');
        return created;
      });

      reply.code(201);
      return ok(request, member);
    },
  );

  app.patch<{ Params: { id: string; membershipId: string }; Body: { role?: string } }>(
    '/api/v1/workspaces/:id/members/:membershipId',
    {
      schema: {
        params: memberParamsSchema,
        body: { type: 'object', additionalProperties: false, required: ['role'], properties: { role: { type: 'string', enum: [...membershipRoles] } } },
      },
    },
    async (request) => {
      const user = await workspaceUser(request, ['platform_admin']);
      const workspaceId = request.params.id;
      const role = request.body.role;
      if (!isValidRole(role)) throw new HttpError(400, 'INVALID_MEMBERSHIP_ROLE');

      const member = await withTransaction(async (client) => {
        const current = await client.query<{ role: string }>(
          `SELECT role FROM memberships WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
          [request.params.membershipId, workspaceId],
        );
        const currentRole = current.rows[0]?.role;
        if (!currentRole) throw new HttpError(404, 'MEMBERSHIP_NOT_FOUND');

        if (currentRole === 'platform_admin' && role !== 'platform_admin') {
          const admins = await countPlatformAdmins(client, workspaceId);
          if (admins <= 1) throw new HttpError(409, 'CANNOT_DEMOTE_LAST_ADMIN', 'The last platform administrator cannot be demoted.');
        }

        await client.query(
          `UPDATE memberships SET role = $3 WHERE id = $1 AND workspace_id = $2`,
          [request.params.membershipId, workspaceId, role],
        );
        await audit(client, workspaceId, user.id, 'membership.update', 'membership', request.params.membershipId, request.requestId);
        const updated = await getMembership(client, request.params.membershipId, workspaceId);
        if (!updated) throw new HttpError(500, 'MEMBERSHIP_UPDATE_FAILED');
        return updated;
      });

      return ok(request, member);
    },
  );

  app.delete<{ Params: { id: string; membershipId: string } }>(
    '/api/v1/workspaces/:id/members/:membershipId',
    { schema: { params: memberParamsSchema } },
    async (request) => {
      const user = await workspaceUser(request, ['platform_admin']);
      const workspaceId = request.params.id;

      const result = await withTransaction(async (client) => {
        const target = await client.query<{ userId: string; role: string }>(
          `SELECT user_id AS "userId", role FROM memberships WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
          [request.params.membershipId, workspaceId],
        );
        const targetRow = target.rows[0];
        if (!targetRow) throw new HttpError(404, 'MEMBERSHIP_NOT_FOUND');

        if (targetRow.userId === user.id) throw new HttpError(409, 'CANNOT_REMOVE_SELF', 'You cannot remove your own membership.');
        if (targetRow.role === 'platform_admin') {
          const admins = await countPlatformAdmins(client, workspaceId);
          if (admins <= 1) throw new HttpError(409, 'CANNOT_REMOVE_LAST_ADMIN', 'The last platform administrator cannot be removed.');
        }

        await client.query(`DELETE FROM memberships WHERE id = $1 AND workspace_id = $2`, [request.params.membershipId, workspaceId]);
        await audit(client, workspaceId, user.id, 'membership.remove', 'membership', request.params.membershipId, request.requestId);
        return { deleted: true, id: request.params.membershipId };
      });

      return ok(request, result);
    },
  );
}
