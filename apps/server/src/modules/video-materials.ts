import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, reviewerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';

type ListQuery = { page: number; pageSize: number; reviewStatus?: string; productId?: string; platform?: string; keyword?: string };

const fields = `id, workspace_id AS "workspaceId", product_id AS "productId", asset_id AS "assetId", title,
  creator_name AS "creatorName", source_platform AS platform, views,
  conversion_rate::float AS "conversionRate", duration_seconds AS "durationSeconds",
  review_status AS "reviewStatus", metadata, created_at AS "createdAt", updated_at AS "updatedAt"`;

const createSchema = {
  type: 'object', additionalProperties: false, required: ['assetId', 'title'],
  properties: {
    assetId: uuidSchema,
    productId: uuidSchema,
    title: { type: 'string', minLength: 1, maxLength: 255 },
    sourcePlatform: { type: 'string', maxLength: 80 },
    creatorName: { type: 'string', maxLength: 120 },
    views: { type: 'integer', minimum: 0 },
    conversionRate: { type: 'number', minimum: 0 },
    durationSeconds: { type: 'integer', minimum: 0 },
  },
};

const reviewSchema = {
  type: 'object', additionalProperties: false,
  properties: { reason: { type: 'string', maxLength: 1000 } },
};

type CreateMaterial = {
  assetId: string; productId?: string; title: string; sourcePlatform?: string; creatorName?: string;
  views?: number; conversionRate?: number; durationSeconds?: number;
};

export async function registerVideoMaterialRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateMaterial }>('/api/v1/video-materials', { schema: { body: createSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const asset = await client.query("SELECT 1 FROM assets WHERE workspace_id=$1 AND id=$2 AND status='ready' AND deleted_at IS NULL FOR SHARE", [user.workspaceId, body.assetId]);
      if (!asset.rowCount) throw new HttpError(404, 'ASSET_NOT_FOUND');
      if (body.productId) {
        const product = await client.query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.productId]);
        if (!product.rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      }
      const result = await client.query(`INSERT INTO video_materials (workspace_id, asset_id, product_id, title, source_platform, creator_name, views, conversion_rate, duration_seconds)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${fields}`,
        [user.workspaceId, body.assetId, body.productId ?? null, body.title.trim(), body.sourcePlatform ?? null, body.creatorName ?? null, body.views ?? 0, body.conversionRate ?? 0, body.durationSeconds ?? 0]);
      const material = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'video_material.create', 'video_material', material.id, request.requestId);
      return material;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: ListQuery }>('/api/v1/video-materials', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties, reviewStatus: { type: 'string', enum: ['pending', 'approved', 'rejected'] }, productId: uuidSchema, platform: { type: 'string' }, keyword: { type: 'string' } } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, reviewStatus, productId, platform, keyword } = request.query;
    const values = [user.workspaceId, reviewStatus ?? null, productId ?? null, platform ?? null, keyword ?? null];
    const base = `FROM video_materials WHERE workspace_id=$1 AND ($2::text IS NULL OR review_status=$2) AND ($3::uuid IS NULL OR product_id=$3) AND ($4::text IS NULL OR source_platform=$4) AND ($5::text IS NULL OR title ILIKE '%'||$5||'%' OR creator_name ILIKE '%'||$5||'%')`;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${fields} ${base} ORDER BY created_at DESC, id DESC LIMIT $6 OFFSET $7`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/video-materials/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${fields} FROM video_materials WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  for (const command of ['approve', 'reject'] as const) {
    app.post<{ Params: { id: string }; Body: { reason?: string } }>(`/api/v1/video-materials/:id/${command}`, { schema: { params: idParams, body: reviewSchema } }, async (request) => {
      const target = command === 'reject' ? reviewerRoles : reviewerRoles;
      const user = await workspaceUser(request, target);
      const reason = request.body?.reason?.trim();
      if (command === 'reject' && !reason) throw new HttpError(400, 'REJECT_REASON_REQUIRED', 'reason is required for rejection');
      const material = await withTransaction(async (client) => {
        const found = await client.query(`SELECT ${fields} FROM video_materials WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [request.params.id, user.workspaceId]);
        const current = found.rows[0];
        if (!current) throw new HttpError(404, 'VIDEO_MATERIAL_NOT_FOUND');
        if (current.reviewStatus !== 'pending') throw new HttpError(409, 'INVALID_TRANSITION', `Material is already ${current.reviewStatus}`);
        const updated = await client.query(`UPDATE video_materials SET review_status=$3, updated_at=now(),
          metadata=jsonb_set(metadata, '{rejectReason}', to_jsonb($4::text), true)
          WHERE id=$1 AND workspace_id=$2 RETURNING ${fields}`,
          [current.id, user.workspaceId, command === 'approve' ? 'approved' : 'rejected', reason ?? null]);
        await audit(client, user.workspaceId, user.id, command === 'approve' ? 'video_material.approve' : 'video_material.reject', 'video_material', current.id, request.requestId);
        return updated.rows[0];
      });
      return ok(request, material);
    });
  }
}
