import type { FastifyInstance } from 'fastify';
import { getSessionUser } from '../../infrastructure/session.js';
import { query } from '../../infrastructure/postgres.js';
import { fail, ok } from '../../types.js';

export async function registerWorkspaceRoutes(app: FastifyInstance) {
  app.get('/api/v1/workspaces', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');
    const result = await query(`SELECT w.id, w.name, w.timezone, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = $1 ORDER BY w.created_at`, [user.id]);
    return ok(request, result?.rows ?? []);
  });
}
