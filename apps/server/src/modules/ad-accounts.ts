import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';

const fields = `id, workspace_id AS "workspaceId", platform, external_account_id AS "externalAccountId",
  display_name AS "displayName", status, metadata, created_at AS "createdAt", updated_at AS "updatedAt"`;

const statuses = ['active', 'paused', 'revoked'] as const;
export type AdAccountStatus = (typeof statuses)[number];

type ListQuery = { page: number; pageSize: number; platform?: string | null; status?: string | null };
type CreateBody = { platform: string; externalAccountId: string; displayName: string; metadata?: Record<string, unknown> };
type UpdateBody = { status?: AdAccountStatus; displayName?: string; metadata?: Record<string, unknown> };

const createSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['platform', 'externalAccountId', 'displayName'],
  properties: {
    platform: { type: 'string', minLength: 1, maxLength: 64 },
    externalAccountId: { type: 'string', minLength: 1, maxLength: 128 },
    displayName: { type: 'string', minLength: 1, maxLength: 200 },
    metadata: { type: 'object' },
  },
};

const updateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: [...statuses] },
    displayName: { type: 'string', minLength: 1, maxLength: 200 },
    metadata: { type: 'object' },
  },
};

export async function registerAdAccountRoutes(app: FastifyInstance) {
  app.get<{ Querystring: ListQuery }>('/api/v1/ad-accounts', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { ...pageProperties, platform: { type: 'string', maxLength: 64 }, status: { type: 'string', enum: [...statuses] } },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, platform, status } = request.query;
    const values = [user.workspaceId, platform ?? null, status ?? null];
    const where = 'WHERE workspace_id=$1 AND ($2::text IS NULL OR platform=$2) AND ($3::text IS NULL OR status=$3)';
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query('SELECT count(*) FROM ad_accounts ' + where, values);
      const rows = await client.query('SELECT ' + fields + ' FROM ad_accounts ' + where + ' ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5', [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: CreateBody }>('/api/v1/ad-accounts', { schema: { body: createSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const source = await client.query("SELECT 1 FROM source_platforms WHERE code=$1 AND status='active'", [body.platform.trim()]);
      if (!source.rowCount) throw new HttpError(400, 'UNSUPPORTED_PLATFORM');
      let created;
      try {
        created = await client.query('INSERT INTO ad_accounts (workspace_id, platform, external_account_id, display_name, metadata) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING ' + fields,
          [user.workspaceId, body.platform.trim(), body.externalAccountId.trim(), body.displayName.trim(), JSON.stringify(body.metadata ?? {})]);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === '23505') throw new HttpError(409, 'AD_ACCOUNT_EXISTS');
        throw error;
      }
      const row = created.rows[0];
      await audit(client, user.workspaceId, user.id, 'ad_account.create', 'ad_account', row.id, request.requestId);
      return row;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Params: { id: string } }>('/api/v1/ad-accounts/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query('SELECT ' + fields + ' FROM ad_accounts WHERE id=$1 AND workspace_id=$2', [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'AD_ACCOUNT_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  app.patch<{ Params: { id: string }; Body: UpdateBody }>('/api/v1/ad-accounts/:id', { schema: { params: idParams, body: updateSchema } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    if (body.status === undefined && body.displayName === undefined && body.metadata === undefined) throw new HttpError(400, 'INVALID_REQUEST', 'No fields to update');
    const outcome = await withTransaction(async (client) => {
      const found = await client.query('SELECT id, status, workspace_id FROM ad_accounts WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [request.params.id, user.workspaceId]);
      const current = found.rows[0];
      if (!current) throw new HttpError(404, 'AD_ACCOUNT_NOT_FOUND');
      if (body.status && body.status === 'revoked' && current.status !== 'revoked') {
        const used = await client.query('SELECT 1 FROM campaigns WHERE workspace_id=$1 AND ad_account_id=$2 AND status NOT IN ($3,$4,$5) LIMIT 1', [user.workspaceId, request.params.id, 'completed', 'failed', 'rejected']);
        if (used.rowCount) throw new HttpError(409, 'AD_ACCOUNT_IN_USE');
      }
      const updated = await client.query(
        'UPDATE ad_accounts SET status=COALESCE($3, status), display_name=COALESCE($4, display_name), metadata=COALESCE($5::jsonb, metadata), updated_at=now() WHERE id=$1 AND workspace_id=$2 RETURNING ' + fields,
        [request.params.id, user.workspaceId, body.status ?? null, body.displayName?.trim() ?? null, body.metadata ? JSON.stringify(body.metadata) : null],
      );
      await audit(client, user.workspaceId, user.id, 'ad_account.update', 'ad_account', request.params.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, outcome);
  });
}