import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { archiveMaterial, revokeVideoMarkSource } from './resource-center-service.js';
import { HttpError, idParams, workspaceUser } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { resolveSharedVideo } from './product-selection/shared-catalogue.js';

async function canReadMaterial(workspaceId: string, id: string): Promise<boolean> {
  const local = await query("SELECT 1 FROM video_materials WHERE workspace_id=$1 AND id=$2 AND metadata->>'archivedAt' IS NULL", [workspaceId, id]);
  return Boolean(local?.rowCount) || Boolean(await resolveSharedVideo(workspaceId, id));
}

export async function registerVideoFavoriteRoutes(app: FastifyInstance) {
  await registerMarkRoutes(app, 'favorite');
  await registerMarkRoutes(app, 'like');
}

async function registerMarkRoutes(app: FastifyInstance, kind: 'favorite' | 'like') {
  const table = kind === 'like' ? 'video_likes' : 'video_favorites';
  const path = '/api/v1/' + (kind === 'like' ? 'video-likes' : 'video-favorites');
  const field = kind === 'like' ? 'liked' : 'favorite';
  app.get(path, async (request) => {
    const user = await workspaceUser(request);
    const result = await query<{ id: string; workspaceId: string }>(
      `SELECT f.material_id AS id, v.workspace_id AS "workspaceId" FROM ` + table + ` f
       JOIN video_materials v ON v.id=f.material_id
       WHERE f.workspace_id=$1 AND f.user_id=$2 AND v.metadata->>'archivedAt' IS NULL
       ORDER BY f.created_at DESC`, [user.workspaceId, user.id]);
    const ids: string[] = [];
    for (const row of result?.rows ?? []) {
      if (row.workspaceId === user.workspaceId || await resolveSharedVideo(user.workspaceId, row.id)) ids.push(row.id);
    }
    return ok(request, ids);
  });
  app.put<{ Params: { id: string } }>(path + '/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    if (!await canReadMaterial(user.workspaceId, request.params.id)) throw new HttpError(404, 'NOT_FOUND', '素材不存在或无权访问');
    const resourceId = await withTransaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [table + ':' + user.workspaceId + ':' + user.id + ':' + request.params.id]);
      await client.query('INSERT INTO ' + table + '(workspace_id,user_id,material_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [user.workspaceId, user.id, request.params.id]);
      return archiveMaterial(client, { workspaceId: user.workspaceId, userId: user.id, type: kind, sourceId: request.params.id, restore: true }, request.params.id);
    });
    return ok(request, { id: request.params.id, [field]: true, resourceCenter: { saved: true, itemId: resourceId } });
  });
  app.delete<{ Params: { id: string } }>(path + '/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    await withTransaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [table + ':' + user.workspaceId + ':' + user.id + ':' + request.params.id]);
      await client.query('DELETE FROM ' + table + ' WHERE workspace_id=$1 AND user_id=$2 AND material_id=$3', [user.workspaceId, user.id, request.params.id]);
      await revokeVideoMarkSource(client, user.workspaceId, user.id, request.params.id, kind);
    });
    return ok(request, { id: request.params.id, [field]: false });
  });
}
