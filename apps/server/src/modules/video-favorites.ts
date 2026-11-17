import type { FastifyInstance } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { HttpError, idParams, workspaceUser } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { resolveSharedVideo } from './product-selection/shared-catalogue.js';

async function canReadMaterial(workspaceId: string, id: string): Promise<boolean> {
  const local = await query("SELECT 1 FROM video_materials WHERE workspace_id=$1 AND id=$2 AND metadata->>'archivedAt' IS NULL", [workspaceId, id]);
  return Boolean(local?.rowCount) || Boolean(await resolveSharedVideo(workspaceId, id));
}

export async function registerVideoFavoriteRoutes(app: FastifyInstance) {
  app.get('/api/v1/video-favorites', async (request, reply) => {
    const user = await workspaceUser(request);
    const result = await query<{ id: string; workspaceId: string }>(
      `SELECT f.material_id AS id, v.workspace_id AS "workspaceId" FROM video_favorites f
       JOIN video_materials v ON v.id=f.material_id
       WHERE f.workspace_id=$1 AND f.user_id=$2 AND v.metadata->>'archivedAt' IS NULL
       ORDER BY f.created_at DESC`, [user.workspaceId, user.id]);
    const ids: string[] = [];
    for (const row of result?.rows ?? []) {
      if (row.workspaceId === user.workspaceId || await resolveSharedVideo(user.workspaceId, row.id)) ids.push(row.id);
    }
    return ok(request, ids);
  });
  app.put<{ Params: { id: string } }>('/api/v1/video-favorites/:id', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request);
    if (!await canReadMaterial(user.workspaceId, request.params.id)) throw new HttpError(404, 'NOT_FOUND', '素材不存在或无权访问');
    await query('INSERT INTO video_favorites(workspace_id,user_id,material_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [user.workspaceId, user.id, request.params.id]);
    return ok(request, { id: request.params.id, favorite: true });
  });
  app.delete<{ Params: { id: string } }>('/api/v1/video-favorites/:id', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request);
    await query('DELETE FROM video_favorites WHERE workspace_id=$1 AND user_id=$2 AND material_id=$3', [user.workspaceId, user.id, request.params.id]);
    return ok(request, { id: request.params.id, favorite: false });
  });
}
