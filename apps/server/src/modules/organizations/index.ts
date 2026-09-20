import type { PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import {
  HttpError,
  workspaceUser,
  uuidSchema,
  pageProperties,
  pageResult,
  audit,
} from '../../infrastructure/http.js';
import { ok } from '../../types.js';

const allowedActions = ['read', 'write', 'manage'] as const;
type AllowedAction = (typeof allowedActions)[number];

const brandAccessGrantFields = `bag.id,
  bag.grantor_workspace_id AS "grantorWorkspaceId",
  bag.granting_workspace_id AS "grantingWorkspaceId",
  bag.grantee_workspace_id AS "granteeWorkspaceId",
  bag.brand_id AS "brandId",
  b.name AS "brandName",
  bag.resource_scope AS "resourceScope",
  bag.actions,
  bag.starts_at AS "startsAt",
  bag.ends_at AS "endsAt",
  bag.revoked_at AS "revokedAt",
  bag.created_by AS "createdBy",
  bag.created_at AS "createdAt",
  bag.updated_at AS "updatedAt"`;

type BrandAccessGrantRecord = {
  id: string;
  grantorWorkspaceId: string;
  grantingWorkspaceId: string;
  granteeWorkspaceId: string;
  brandId: string;
  brandName: string;
  resourceScope: string;
  actions: string[];
  startsAt: string;
  endsAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

type BrandAccessGrantQuery = {
  page?: string;
  pageSize?: string;
  brandId?: string;
  activeOnly?: string;
};

type CreateBrandAccessGrantBody = {
  granteeWorkspaceId?: string;
  brandId?: string;
  actions?: string[];
  startsAt?: string;
  endsAt?: string;
  resource?: string;
  resourceId?: string;
};

const brandAccessGrantCreateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['granteeWorkspaceId', 'brandId', 'actions', 'startsAt', 'endsAt'],
  properties: {
    granteeWorkspaceId: uuidSchema,
    brandId: uuidSchema,
    actions: { type: 'array', minItems: 1, items: { type: 'string', enum: [...allowedActions] } },
    startsAt: { type: 'string', format: 'date-time' },
    endsAt: { type: 'string', format: 'date-time' },
    resource: { type: 'string', minLength: 1, maxLength: 80 },
    resourceId: uuidSchema,
  },
};

const brandAccessGrantQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...pageProperties,
    brandId: uuidSchema,
    activeOnly: { type: 'string', enum: ['true', 'false'] },
  },
};

function positiveInteger(value: string | undefined, fallback: number, maximum: number) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, maximum);
}

function parseGrantDate(value: string | undefined, field: string) {
  if (!value) throw new HttpError(400, 'INVALID_GRANT_DATE', `${field} is required`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, 'INVALID_GRANT_DATE', `${field} must be a valid date-time`);
  return date;
}

async function getBrandAccessGrant(client: PoolClient, id: string) {
  const result = await client.query<BrandAccessGrantRecord>(
    `SELECT ${brandAccessGrantFields}
       FROM brand_access_grants bag
       JOIN brands b ON b.id = bag.brand_id
      WHERE bag.id = $1`,
    [id],
  );
  return result.rows[0] as BrandAccessGrantRecord | undefined;
}

export async function registerOrganizationRoutes(app: FastifyInstance) {
  app.get('/api/v1/brands', async (request) => {
    const user = await workspaceUser(request);
    const result = await query<{
      id: string;
      workspaceId: string;
      name: string;
      metadata: Record<string, unknown>;
      createdAt: string;
    }>(
      `SELECT b.id,
              wb.workspace_id AS "workspaceId",
              b.name,
              b.metadata,
              b.created_at AS "createdAt"
         FROM workspace_brands wb
         JOIN brands b ON b.id = wb.brand_id
        WHERE wb.workspace_id = $1
        ORDER BY b.created_at ASC, b.id ASC`,
      [user.workspaceId],
    );
    return ok(request, { items: result?.rows ?? [] });
  });

  app.post<{ Body: { name?: string; metadata?: Record<string, unknown> } }>('/api/v1/brands', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 160 },
          metadata: { type: 'object' },
        },
      },
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request, ['platform_admin', 'agency_operator']);
    const name = (request.body.name ?? '').trim();
    if (!name) throw new HttpError(400, 'INVALID_BRAND_NAME', 'Brand name is required');
    const metadata = request.body.metadata ?? {};
    const brand = await withTransaction(async (client) => {
      const inserted = await client.query<{
        id: string;
        workspaceId: string;
        name: string;
        metadata: Record<string, unknown>;
        createdAt: string;
      }>(`WITH new_brand AS (
           INSERT INTO brands (name, metadata)
           VALUES ($1, $2::jsonb)
           RETURNING id, name, metadata, created_at
         ), link AS (
           INSERT INTO workspace_brands (workspace_id, brand_id)
           SELECT $3, id FROM new_brand
           RETURNING brand_id
         )
         SELECT nb.id,
                $3 AS "workspaceId",
                nb.name,
                nb.metadata,
                nb.created_at AS "createdAt"
           FROM new_brand nb
           JOIN link l ON l.brand_id = nb.id`, [name, JSON.stringify(metadata), user.workspaceId]);
      const row = inserted.rows[0];
      if (!row) throw new HttpError(500, 'BRAND_CREATE_FAILED');
      await audit(client, user.workspaceId, user.id, 'brand.create', 'brand', row.id, request.requestId);
      return row;
    });
    reply.code(201);
    return ok(request, brand);
  });

  app.get<{ Querystring: BrandAccessGrantQuery }>(
    '/api/v1/brand-access-grants',
    { schema: { querystring: brandAccessGrantQuerySchema } },
    async (request) => {
      const user = await workspaceUser(request);
      const page = positiveInteger(request.query.page, 1, 100_000);
      const pageSize = positiveInteger(request.query.pageSize, 20, 100);
      const brandId = request.query.brandId ?? null;
      const activeOnly = request.query.activeOnly === 'true';
      const values = [user.workspaceId, brandId, activeOnly];

      const where = `FROM brand_access_grants bag
        JOIN brands b ON b.id = bag.brand_id
       WHERE ($1 = bag.grantor_workspace_id OR $1 = bag.grantee_workspace_id)
         AND ($2::uuid IS NULL OR bag.brand_id = $2)
         AND ($3::boolean = false OR (
               bag.revoked_at IS NULL
               AND bag.starts_at <= now()
               AND (bag.ends_at IS NULL OR bag.ends_at > now())
             ))`;

      const totalResult = await query<{ count: string }>(`SELECT count(*)::text AS count ${where}`, values);
      const rows = await query<BrandAccessGrantRecord>(
        `SELECT ${brandAccessGrantFields} ${where}
         ORDER BY bag.created_at DESC, bag.id DESC
         LIMIT $4 OFFSET $5`,
        [...values, pageSize, (page - 1) * pageSize],
      );

      return ok(request, pageResult(rows?.rows ?? [], rows && totalResult ? Number(totalResult.rows[0]?.count ?? 0) : 0, page, pageSize));
    },
  );

  app.post<{ Body: CreateBrandAccessGrantBody }>(
    '/api/v1/brand-access-grants',
    { schema: { body: brandAccessGrantCreateSchema } },
    async (request, reply) => {
      const user = await workspaceUser(request, ['platform_admin', 'agency_operator']);
      const body = request.body;

      const grant = await withTransaction(async (client) => {
        const grantorWorkspaceId = user.workspaceId;
        const granteeWorkspaceId = body.granteeWorkspaceId;
        const brandId = body.brandId;

        if (!granteeWorkspaceId || !brandId) throw new HttpError(400, 'INVALID_GRANT_REQUEST', 'granteeWorkspaceId and brandId are required');
        if (grantorWorkspaceId === granteeWorkspaceId) throw new HttpError(400, 'INVALID_GRANT_WORKSPACE', 'grantor and grantee Workspace must be different');

        const grantor = await client.query(
          `SELECT 1 FROM workspaces WHERE id = $1 FOR SHARE`,
          [grantorWorkspaceId],
        );
        if (!grantor.rowCount) throw new HttpError(404, 'WORKSPACE_NOT_FOUND');

        const grantee = await client.query(
          `SELECT 1 FROM workspaces WHERE id = $1 FOR SHARE`,
          [granteeWorkspaceId],
        );
        if (!grantee.rowCount) throw new HttpError(404, 'GRANTEE_WORKSPACE_NOT_FOUND');

        const brand = await client.query(
          `SELECT 1 FROM brands WHERE id = $1 FOR SHARE`,
          [brandId],
        );
        if (!brand.rowCount) throw new HttpError(404, 'BRAND_NOT_FOUND');

        const defaultOwner = await client.query(
          `SELECT 1 FROM workspace_brands WHERE workspace_id = $1 AND brand_id = $2 FOR SHARE`,
          [grantorWorkspaceId, brandId],
        );
        if (!defaultOwner.rowCount) throw new HttpError(403, 'BRAND_NOT_OWNED_BY_WORKSPACE', 'The current Workspace must own the Brand before creating an access grant.');

        const startsAt = parseGrantDate(body.startsAt, 'startsAt');
        const endsAt = parseGrantDate(body.endsAt, 'endsAt');
        if (startsAt >= endsAt) throw new HttpError(400, 'INVALID_GRANT_DATE_RANGE', 'startsAt must be earlier than endsAt');

        const resource = body.resource?.trim();
        const resourceId = body.resourceId;
        if (resource && !resourceId) throw new HttpError(400, 'INVALID_RESOURCE_SCOPE', 'resourceId is required when resource is provided');
        if (!resource && resourceId) throw new HttpError(400, 'INVALID_RESOURCE_SCOPE', 'resource is required when resourceId is provided');
        const resourceScope = resource ? `${resource}:${resourceId}` : '';

        const actions = body.actions ?? [];
        if (!actions.length) throw new HttpError(400, 'INVALID_GRANT_ACTIONS', 'actions must not be empty');
        for (const action of actions) {
          if (!(allowedActions as readonly string[]).includes(action)) {
            throw new HttpError(400, 'INVALID_GRANT_ACTIONS', `Unsupported action: ${action}`);
          }
        }

        const overlap = await client.query(
          `SELECT 1
             FROM brand_access_grants
            WHERE grantor_workspace_id = $1
              AND grantee_workspace_id = $2
              AND brand_id = $3
              AND resource_scope = $4
              AND revoked_at IS NULL
              AND starts_at < $5
              AND (ends_at IS NULL OR ends_at > $6)
            LIMIT 1`,
          [grantorWorkspaceId, granteeWorkspaceId, brandId, resourceScope, body.endsAt, body.startsAt],
        );
        if (overlap.rowCount) throw new HttpError(409, 'BRAND_ACCESS_GRANT_CONFLICT', 'An active overlapping grant already exists for this Brand and resource scope.');

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO brand_access_grants
             (grantor_workspace_id, granting_workspace_id, grantee_workspace_id, brand_id,
              resource_scope, actions, starts_at, ends_at, created_by)
           VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id`,
          [grantorWorkspaceId, granteeWorkspaceId, brandId, resourceScope, actions, body.startsAt, body.endsAt, user.id],
        );

        await audit(
          client,
          grantorWorkspaceId,
          user.id,
          'brand_access_grant.create',
          'brand_access_grant',
          inserted.rows[0].id,
          request.requestId,
        );

        const created = await getBrandAccessGrant(client, inserted.rows[0].id);
        if (!created) throw new HttpError(500, 'BRAND_ACCESS_GRANT_CREATE_FAILED');
        return created;
      });

      reply.code(201);
      return ok(request, grant);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/brand-access-grants/:id/revoke',
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuidSchema }, additionalProperties: false } } },
    async (request) => {
      const user = await workspaceUser(request, ['platform_admin', 'agency_operator']);

      const grant = await withTransaction(async (client) => {
        const revoked = await client.query<{ id: string }>(
          `UPDATE brand_access_grants
              SET revoked_at = now(), updated_at = now()
            WHERE id = $1
              AND grantor_workspace_id = $2
              AND revoked_at IS NULL
            RETURNING id`,
          [request.params.id, user.workspaceId],
        );

        if (!revoked.rowCount) {
          const existing = await client.query<{ revokedAt: string | null }>(
            `SELECT revoked_at AS "revokedAt"
               FROM brand_access_grants
              WHERE id = $1 AND grantor_workspace_id = $2`,
            [request.params.id, user.workspaceId],
          );
          if (!existing.rowCount) throw new HttpError(404, 'BRAND_ACCESS_GRANT_NOT_FOUND');
          if (existing.rows[0]?.revokedAt) throw new HttpError(409, 'BRAND_ACCESS_GRANT_ALREADY_REVOKED');
          throw new HttpError(404, 'BRAND_ACCESS_GRANT_NOT_FOUND');
        }

        await audit(
          client,
          user.workspaceId,
          user.id,
          'brand_access_grant.revoke',
          'brand_access_grant',
          revoked.rows[0].id,
          request.requestId,
        );

        const record = await getBrandAccessGrant(client, revoked.rows[0].id);
        if (!record) throw new HttpError(500, 'BRAND_ACCESS_GRANT_REVOKE_FAILED');
        return record;
      });

      return ok(request, grant);
    },
  );
}

