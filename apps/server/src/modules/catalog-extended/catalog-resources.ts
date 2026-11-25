import type { FastifyInstance, FastifyRequest } from 'fastify';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../../infrastructure/http.js';
import { ok } from '../../types.js';
import { PageQuery } from './shared.js';
import { freezeSnapshotProducts, snapshotArchiveItems } from '../selection-snapshot-archive.js';

const categoryFields = `id, workspace_id AS "workspaceId", parent_id AS "parentId", name, slug, level,
  sort_order AS "sortOrder", status, created_at AS "createdAt", updated_at AS "updatedAt"`;
const channelFields = `id, workspace_id AS "workspaceId", code, name, status, metadata,
  created_at AS "createdAt", updated_at AS "updatedAt"`;
const creatorFields = `id, workspace_id AS "workspaceId", external_id AS "externalId", display_name AS "displayName",
  platform, tier, follower_count AS "followerCount", metadata, created_at AS "createdAt", updated_at AS "updatedAt"`;
const snapshotFields = `id, workspace_id AS "workspaceId", name, product_ids AS "productIds", filters,
  source_period AS "sourcePeriod", created_by AS "createdBy", created_at AS "createdAt"`;

const categoryCreateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'slug'],
  properties: {
    parentId: uuidSchema,
    name: { type: 'string', minLength: 1, maxLength: 200 },
    slug: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[a-zA-Z0-9_-]+$' },
    level: { type: 'integer', minimum: 1, maximum: 5 },
    sortOrder: { type: 'integer' },
    status: { type: 'string', enum: ['active', 'archived'] },
  },
};

const channelCreateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'name'],
  properties: {
    code: { type: 'string', minLength: 1, maxLength: 120, pattern: '^[a-zA-Z0-9_-]+$' },
    name: { type: 'string', minLength: 1, maxLength: 200 },
    status: { type: 'string', enum: ['active', 'archived'] },
    metadata: { type: 'object' },
  },
};

const creatorCreateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['displayName', 'platform'],
  properties: {
    externalId: { type: 'string', maxLength: 160 },
    displayName: { type: 'string', minLength: 1, maxLength: 160 },
    platform: { type: 'string', minLength: 1, maxLength: 80 },
    tier: { type: 'string', maxLength: 80 },
    followerCount: { type: 'integer', minimum: 0 },
    metadata: { type: 'object' },
  },
};

const snapshotCreateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    productIds: { type: 'array', items: uuidSchema, maxItems: 500 },
    filters: { type: 'object' },
    sourcePeriod: { type: 'string', maxLength: 200 },
  },
};

type CategoryBody = { parentId?: string; name: string; slug: string; level?: number; sortOrder?: number; status?: 'active' | 'archived' };
type ChannelBody = { code: string; name: string; status?: 'active' | 'archived'; metadata?: Record<string, unknown> };
type CreatorBody = { externalId?: string; displayName: string; platform: string; tier?: string; followerCount?: number; metadata?: Record<string, unknown> };
type SnapshotBody = { name?: string; productIds?: string[]; filters?: Record<string, unknown>; sourcePeriod?: string };
type ListQuery = PageQuery;

export async function registerCatalogExtendedResourceRoutes(app: FastifyInstance) {
  app.get<{ Querystring: ListQuery }>('/api/v1/categories', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20 } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query('SELECT count(*) FROM categories WHERE workspace_id=$1 AND status=$2', [user.workspaceId, 'active']);
      const rows = await client.query(`SELECT ${categoryFields} FROM categories WHERE workspace_id=$1 AND status=$2 ORDER BY level, sort_order, created_at DESC, id DESC LIMIT $3 OFFSET $4`, [user.workspaceId, 'active', pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: CategoryBody }>('/api/v1/categories', { schema: { body: categoryCreateSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      if (body.parentId) {
        const parent = await client.query('SELECT 1 FROM categories WHERE workspace_id=$1 AND id=$2 AND status=$3 FOR SHARE', [user.workspaceId, body.parentId, 'active']);
        if (!parent.rowCount) throw new HttpError(404, 'PARENT_CATEGORY_NOT_FOUND');
      }
      const level = body.level ?? (body.parentId ? 2 : 1);
      const result = await client.query(`INSERT INTO categories(workspace_id,parent_id,name,slug,level,sort_order,status)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING ${categoryFields}`,
        [user.workspaceId, body.parentId ?? null, body.name.trim(), body.slug.trim(), level, body.sortOrder ?? 0, body.status ?? 'active']);
      const category = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'category.create', 'category', category.id, request.requestId);
      return category;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: ListQuery }>('/api/v1/channels', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20 } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query('SELECT count(*) FROM channels WHERE workspace_id=$1 AND status=$2', [user.workspaceId, 'active']);
      const rows = await client.query(`SELECT ${channelFields} FROM channels WHERE workspace_id=$1 AND status=$2 ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`, [user.workspaceId, 'active', pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: ChannelBody }>('/api/v1/channels', { schema: { body: channelCreateSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const result = await client.query(`INSERT INTO channels(workspace_id,code,name,status,metadata)
        VALUES($1,$2,$3,$4,$5::jsonb) RETURNING ${channelFields}`,
        [user.workspaceId, body.code.trim(), body.name.trim(), body.status ?? 'active', JSON.stringify(body.metadata ?? {})]);
      const channel = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'channel.create', 'channel', channel.id, request.requestId);
      return channel;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: ListQuery }>('/api/v1/creators', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20 } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query('SELECT count(*) FROM creators WHERE workspace_id=$1', [user.workspaceId]);
      const rows = await client.query(`SELECT ${creatorFields} FROM creators WHERE workspace_id=$1 ORDER BY follower_count DESC, created_at DESC, id DESC LIMIT $2 OFFSET $3`, [user.workspaceId, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: CreatorBody }>('/api/v1/creators', { schema: { body: creatorCreateSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const result = await client.query(`INSERT INTO creators(workspace_id,external_id,display_name,platform,tier,follower_count,metadata)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING ${creatorFields}`,
        [user.workspaceId, body.externalId ?? null, body.displayName.trim(), body.platform.trim(), body.tier ?? null, body.followerCount ?? 0, JSON.stringify(body.metadata ?? {})]);
      const creator = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'creator.create', 'creator', creator.id, request.requestId);
      return creator;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: ListQuery & {mine?:boolean} }>('/api/v1/selection-snapshots', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties, mine:{type:'boolean'} } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20 } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const owner=request.query.mine?user.id:null;
      const count = await client.query('SELECT count(*) FROM selection_snapshots WHERE workspace_id=$1 AND ($2::uuid IS NULL OR created_by=$2)', [user.workspaceId,owner]);
      const rows = await client.query(`SELECT ${snapshotFields} FROM selection_snapshots WHERE workspace_id=$1 AND ($4::uuid IS NULL OR created_by=$4) ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [user.workspaceId, pageSize, (page - 1) * pageSize,owner]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: SnapshotBody }>('/api/v1/selection-snapshots', { schema: { body: snapshotCreateSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const productIds = [...new Set(body.productIds ?? [])];
    const outcome = await withTransaction(async (client) => {
      let frozenProducts: {id:string;title:string;metadata:Record<string,unknown>}[] = [];
      if (productIds.length) {
        const products = await client.query<{id:string;title:string;metadata:Record<string,unknown>}>('SELECT * FROM products WHERE workspace_id=$1 AND id = ANY($2::uuid[]) AND status=$3 FOR SHARE', [user.workspaceId, productIds, 'active']);
        if (products.rowCount !== productIds.length) throw new HttpError(400, 'INVALID_PRODUCT_IDS', 'One or more productIds do not exist in this workspace');
        frozenProducts = products.rows;
      }
      const result = await client.query(`INSERT INTO selection_snapshots(workspace_id,name,product_ids,filters,source_period,created_by)
        VALUES($1,$2,$3::uuid[],$4::jsonb,$5,$6) RETURNING ${snapshotFields}`,
        [user.workspaceId, body.name ?? null, productIds, JSON.stringify(body.filters ?? {}), body.sourcePeriod ?? null, user.id]);
      const snapshot = result.rows[0];
      const resourceCenter = await freezeSnapshotProducts(client,user.workspaceId,user.id,snapshot.id,frozenProducts);
      await audit(client, user.workspaceId, user.id, 'selection_snapshot.create', 'selection_snapshot', snapshot.id, request.requestId);
      return {...snapshot,resourceCenter};
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Params: { id: string } }>('/api/v1/selection-snapshots/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${snapshotFields} FROM selection_snapshots WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'SELECTION_SNAPSHOT_NOT_FOUND');
    return ok(request, {...result.rows[0],items:await snapshotArchiveItems(request.params.id,user.workspaceId)});
  });

  app.post<{ Params: {id:string} }>('/api/v1/selection-snapshots/:id/retry-images', {schema:{params:idParams}}, async request=>{
    const user=await workspaceUser(request,writerRoles);
    await withTransaction(async client=>{
      const snapshot=await client.query('SELECT 1 FROM selection_snapshots WHERE id=$1 AND workspace_id=$2 AND created_by=$3 FOR SHARE',
        [request.params.id,user.workspaceId,user.id]);
      if (!snapshot.rowCount) throw new HttpError(404,'SELECTION_SNAPSHOT_NOT_FOUND');
      await client.query(`UPDATE selection_snapshot_items SET archive_status='pending',archive_attempts=0,
        archive_error=NULL,archive_next_at=now(),updated_at=now() WHERE snapshot_id=$1 AND archive_status='failed'`,[request.params.id]);
      await audit(client,user.workspaceId,user.id,'selection_snapshot.retry_images','selection_snapshot',request.params.id,request.requestId);
    });
    return ok(request,{queued:true});
  });
}
