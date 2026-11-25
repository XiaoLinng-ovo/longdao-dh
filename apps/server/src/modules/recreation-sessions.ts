import { randomUUID } from 'node:crypto';
import { creationAssetAccess } from './creation-privacy.js';
import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, audit, idParams, uuidSchema, workspaceUser, writerRoles } from '../infrastructure/http.js';
import { validateProductBrief, type ProductBrief } from '../infrastructure/original-plan.js';
import { ok } from '../types.js';

type RecreationRow = {
  id: string;
  name: string;
  appearance: string;
  facts: string[];
  prohibitedClaims: string;
  imageAssetIds: string[];
  revision: string;
};

const sessionFields = `id, name, appearance, facts, prohibited_claims AS "prohibitedClaims",
  image_asset_ids AS "imageAssetIds", revision`;

export async function recreationBrief(workspaceId: string, sessionId: string): Promise<ProductBrief> {
  const result = await query<RecreationRow>(
    `SELECT ${sessionFields} FROM recreation_sessions WHERE id=$1 AND workspace_id=$2`,
    [sessionId, workspaceId],
  );
  const row = result?.rows[0];
  if (!row) throw new HttpError(404, 'RECREATION_SESSION_NOT_FOUND', '复刻会话不存在或无权访问');
  return {
    name: row.name,
    appearance: row.appearance,
    facts: Array.isArray(row.facts) ? row.facts : [],
    prohibitedClaims: row.prohibitedClaims,
    imageAssetIds: Array.isArray(row.imageAssetIds) ? row.imageAssetIds : [],
    revision: row.revision,
  };
}

async function validateReferenceImages(workspaceId: string, imageAssetIds: string[], userId: string) {
  if (new Set(imageAssetIds).size !== imageAssetIds.length) {
    throw new HttpError(400, 'RECREATION_IMAGE_INVALID', '参考图不能重复');
  }
  if (!imageAssetIds.length) return;
  const result = await query<{ id: string }>(
    `SELECT id FROM assets WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND asset_type='image'
       AND mime_type IN ('image/png','image/jpeg','image/webp') AND status='ready' AND deleted_at IS NULL
       AND byte_size>0 AND byte_size<=8388608 AND source_asset_id IS NULL
       AND COALESCE(metadata->>'kind','') NOT IN ('analysis-frame','appeal-private')
       AND ${creationAssetAccess('assets', '$3')}`,
    [workspaceId, imageAssetIds, userId],
  );
  if ((result?.rowCount ?? 0) !== imageAssetIds.length) {
    throw new HttpError(400, 'RECREATION_IMAGE_INVALID', '参考图不可用，请上传 PNG、JPEG 或 WebP 图片');
  }
}

function normalizeBrief(input: ProductBrief): ProductBrief {
  const brief = validateProductBrief(input);
  return { ...brief, revision: randomUUID() };
}

export async function registerRecreationSessionRoutes(app: FastifyInstance) {
  app.post('/api/v1/recreation-sessions', async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const session = await withTransaction(async (client) => {
      const result = await client.query<RecreationRow>(
        `INSERT INTO recreation_sessions(workspace_id,created_by,name,appearance,facts,prohibited_claims)
         VALUES($1,$2,'复刻素材','主体外观、材质和颜色与上传参考图保持一致',$3::jsonb,'不得虚构价格、功效、认证或销售数据')
         RETURNING ${sessionFields}`,
        [user.workspaceId, user.id, JSON.stringify(['画面主体必须与上传的参考图保持一致'])],
      );
      await audit(client, user.workspaceId, user.id, 'recreation.session.create', 'recreation_session', result.rows[0].id, request.requestId);
      return result.rows[0];
    });
    return ok(request, { ...session, facts: session.facts ?? [], imageAssetIds: session.imageAssetIds ?? [] });
  });

  app.get<{ Params: { id: string } }>('/api/v1/recreation-sessions/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const brief=await recreationBrief(user.workspaceId, request.params.id);
    const sources=await query<{id:string}>(`WITH latest_batch AS (
        SELECT id FROM fission_batches WHERE workspace_id=$1 AND recreation_session_id=$2::uuid AND ($3::uuid IS NULL OR created_by=$3) AND deleted_at IS NULL
        ORDER BY created_at DESC,id DESC LIMIT 1
      ), selected_sources AS (
        SELECT i.source_video_id AS id,i.position FROM fission_batch_items i
        JOIN latest_batch b ON b.id=i.batch_id WHERE i.workspace_id=$1
      )
      SELECT v.id FROM video_materials v LEFT JOIN selected_sources s ON s.id=v.id
      WHERE v.workspace_id=$1 AND v.metadata->>'archivedAt' IS NULL
        AND (s.id IS NOT NULL OR (NOT EXISTS(SELECT 1 FROM latest_batch) AND v.metadata->>'recreationSessionId'=$2::text))
      ORDER BY s.position NULLS LAST,v.created_at,v.id`,[user.workspaceId,request.params.id,user.id]);
    return ok(request,{...brief,sourceVideoIds:sources?.rows.map(row=>row.id)??[]});
  });

  app.put<{ Params: { id: string }; Body: ProductBrief }>('/api/v1/recreation-sessions/:id', {
    schema: { params: idParams },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const brief = normalizeBrief(request.body);
    await validateReferenceImages(user.workspaceId, brief.imageAssetIds, user.id);
    await withTransaction(async (client) => {
      const result = await client.query(
        `UPDATE recreation_sessions SET name=$3,appearance=$4,facts=$5::jsonb,prohibited_claims=$6,
           image_asset_ids=$7::uuid[],revision=$8,updated_at=now()
         WHERE id=$1 AND workspace_id=$2`,
        [request.params.id, user.workspaceId, brief.name, brief.appearance, JSON.stringify(brief.facts), brief.prohibitedClaims, brief.imageAssetIds, brief.revision],
      );
      if (!result.rowCount) throw new HttpError(404, 'RECREATION_SESSION_NOT_FOUND');
      await audit(client, user.workspaceId, user.id, 'recreation.session.update', 'recreation_session', request.params.id, request.requestId);
    });
    return ok(request, brief);
  });

  app.put<{ Params: { id: string }; Body: { imageAssetIds: string[] } }>('/api/v1/recreation-sessions/:id/images', {
    schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['imageAssetIds'], properties: { imageAssetIds: { type: 'array', maxItems: 4, items: uuidSchema } } } },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    await validateReferenceImages(user.workspaceId, request.body.imageAssetIds, user.id);
    const current = await recreationBrief(user.workspaceId, request.params.id);
    const brief = { ...current, imageAssetIds: request.body.imageAssetIds, revision: randomUUID() };
    await withTransaction(async (client) => {
      const result = await client.query(
        `UPDATE recreation_sessions SET image_asset_ids=$3::uuid[],revision=$4,updated_at=now() WHERE id=$1 AND workspace_id=$2`,
        [request.params.id, user.workspaceId, brief.imageAssetIds, brief.revision],
      );
      if (!result.rowCount) throw new HttpError(404, 'RECREATION_SESSION_NOT_FOUND');
      await audit(client, user.workspaceId, user.id, 'recreation.session.images.update', 'recreation_session', request.params.id, request.requestId);
    });
    return ok(request, brief);
  });
}
