import type { FastifyInstance } from 'fastify';
import { getSessionUser } from '../../infrastructure/session.js';
import { query } from '../../infrastructure/postgres.js';
import { HttpError, workspaceUser } from '../../infrastructure/http.js';
import { fail, ok } from '../../types.js';

export async function registerWorkspaceRoutes(app: FastifyInstance) {
  app.get('/api/v1/workspaces', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');
    const result = await query(`SELECT w.id,w.name,w.timezone,m.role FROM workspaces w JOIN memberships m ON m.workspace_id=w.id
      JOIN organizations o ON o.id=w.organization_id WHERE m.user_id=$1 AND m.status='active' AND o.status='active' ORDER BY w.created_at`, [user.id]);
    return ok(request, result?.rows ?? []);
  });

  // 当前产品是单一登录上下文：账号权限来自登录会话，不允许在平台内切换工作空间。
  // 保留旧路由以便旧客户端得到明确错误，但绝不再修改 session.workspace_id。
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
    await workspaceUser(request);
    throw new HttpError(410, 'WORKSPACE_SWITCHING_DISABLED', '工作空间不能在平台内切换，请退出当前账号后重新登录。');
  });
}
