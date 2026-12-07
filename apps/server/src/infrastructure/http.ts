import type { PoolClient } from 'pg';
import type { FastifyRequest } from 'fastify';
import { getSessionUser, hasSessionCookie } from './session.js';

export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message = code) { super(message); }
}
export const uuidSchema = { type: 'string', format: 'uuid' };
export const idParams = { type: 'object', required: ['id'], properties: { id: uuidSchema }, additionalProperties: false };
export const pageProperties = { page: { type: 'integer', minimum: 1, maximum: 100000, default: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 } };
export const writerRoles = ['brand_operator', 'agency_operator', 'tenant_admin', 'platform_admin'];
export const reviewerRoles = ['platform_admin'];
export const workerRoles = ['platform_admin'];
export async function platformUser(request: FastifyRequest) {
  const user = await getSessionUser(request);
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED');
  if (!user.isPlatformAdmin) throw new HttpError(403, 'PLATFORM_ADMIN_REQUIRED');
  return user;
}
export async function tenantAdmin(request: FastifyRequest) {
  return workspaceUser(request, ['tenant_admin', 'platform_admin']);
}
/** Platform authority and enterprise membership are independent identities. */
export async function platformWorkspaceUser(request: FastifyRequest) {
  const user = await workspaceUser(request);
  if (!user.isPlatformAdmin) throw new HttpError(403, 'PLATFORM_ADMIN_REQUIRED', '仅平台管理员可以使用此登录功能');
  return user;
}
export async function workspaceUser(request: FastifyRequest, roles?: string[]) {
  const user = await getSessionUser(request);
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED');
  const expectedUser=request.headers['x-expected-user-id'],expectedWorkspace=request.headers['x-expected-workspace-id'];
  const creationWrite=['/api/v1/fission-batches','/api/v1/recreation-sessions'].some(path=>request.url.startsWith(path))&&!['GET','HEAD','OPTIONS'].includes(request.method);
  if(creationWrite&&hasSessionCookie(request)&&(!expectedUser||!expectedWorkspace))throw new HttpError(409,'SESSION_CONTEXT_REQUIRED','登录状态需要重新确认，请刷新页面后继续');
  if((expectedUser!==undefined&&expectedUser!==user.id)||(expectedWorkspace!==undefined&&expectedWorkspace!==(user.workspaceId??'none'))){
    throw new HttpError(409,'SESSION_CONTEXT_CHANGED','登录账号或企业已变化，请刷新页面后继续');
  }
  if (user.status !== 'active' || !user.canUsePlatform) throw new HttpError(403, 'PLATFORM_ACCESS_DENIED');
  if (!user.workspaceId || !user.membershipRole || user.membershipStatus !== 'active' || user.organizationStatus !== 'active') throw new HttpError(403, 'WORKSPACE_ACCESS_DENIED');
  if (roles && !roles.includes(user.membershipRole)) throw new HttpError(403, 'FORBIDDEN');
  return { ...user, workspaceId: user.workspaceId, role: user.membershipRole };
}
export function pageResult(items: unknown[], total: number, page: number, pageSize: number) {
  return { items, total, pageInfo: { page, pageSize, totalPages: Math.ceil(total / pageSize), hasNextPage: page * pageSize < total, hasPreviousPage: page > 1 } };
}
export async function audit(client: PoolClient, workspaceId: string | null, actor: string, action: string, resource: string, id: string | null, requestId: string) {
  await client.query(`INSERT INTO audit_logs(workspace_id,actor_user_id,action,resource_type,resource_id,request_id,result) VALUES($1,$2,$3,$4,$5,$6,'success')`, [workspaceId,actor,action,resource,id,requestId]);
}

