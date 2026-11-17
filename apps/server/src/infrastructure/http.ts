import type { PoolClient } from 'pg';
import type { FastifyRequest } from 'fastify';
import { getSessionUser } from './session.js';

export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message = code) { super(message); }
}
export const uuidSchema = { type: 'string', format: 'uuid' };
export const idParams = { type: 'object', required: ['id'], properties: { id: uuidSchema }, additionalProperties: false };
export const pageProperties = { page: { type: 'integer', minimum: 1, maximum: 100000, default: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 } };
export const writerRoles = ['brand_operator', 'creator', 'agency_operator', 'platform_admin'];
export const reviewerRoles = ['platform_admin'];
export const workerRoles = ['platform_admin'];
export async function workspaceUser(request: FastifyRequest, roles?: string[]) {
  const user = await getSessionUser(request);
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED');
  if (user.status !== 'active' || !user.canUsePlatform) throw new HttpError(403, 'PLATFORM_ACCESS_DENIED');
  if (!user.workspaceId || !user.role) throw new HttpError(403, 'WORKSPACE_ACCESS_DENIED');
  if (roles && !roles.includes(user.role)) throw new HttpError(403, 'FORBIDDEN');
  return { ...user, workspaceId: user.workspaceId, role: user.role };
}
export function pageResult(items: unknown[], total: number, page: number, pageSize: number) {
  return { items, total, pageInfo: { page, pageSize, totalPages: Math.ceil(total / pageSize), hasNextPage: page * pageSize < total, hasPreviousPage: page > 1 } };
}
export async function audit(client: PoolClient, workspaceId: string, actor: string, action: string, resource: string, id: string | null, requestId: string) {
  await client.query(`INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,request_id,result) VALUES($1,$2,$3,$4,$5,$6,'success')`, [workspaceId,actor,action,resource,id,requestId]);
}

