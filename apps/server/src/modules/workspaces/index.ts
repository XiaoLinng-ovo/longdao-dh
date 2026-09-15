import type { FastifyInstance } from 'fastify';
import { getSessionUser, updateSessionWorkspace } from '../../infrastructure/session.js';
import { query } from '../../infrastructure/postgres.js';
import { HttpError, workspaceUser } from '../../infrastructure/http.js';
import { fail, ok } from '../../types.js';

export async function registerWorkspaceRoutes(app: FastifyInstance) {
  app.get('/api/v1/workspaces', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');
    const result = await query(`SELECT w.id, w.name, w.timezone, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = $1 ORDER BY w.created_at`, [user.id]);
    return ok(request, result?.rows ?? []);
  });

  app.post<{ Params: { id: string } }>('/api/v1/workspaces/:id/select', {
    schema: {
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
        additionalProperties: false,
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const membership = await query(`SELECT workspace_id, role FROM memberships WHERE user_id=$1 AND workspace_id=$2`, [user.id, request.params.id]);
    if (!membership?.rows[0]) throw new HttpError(404, 'WORKSPACE_NOT_FOUND');
    await updateSessionWorkspace(request, request.params.id);
    return ok(request, { workspaceId: membership.rows[0].workspace_id, role: membership.rows[0].role });
  });
}
