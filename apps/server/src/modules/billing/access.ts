import type { FastifyRequest } from 'fastify';
import { workspaceUser, HttpError } from '../../infrastructure/http.js';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { accountForWorkspace, requireActive, requirePlatformBillingOperator } from './service.js';

export async function subscriptionAccessGuard(request:FastifyRequest) {
  const path=request.url.split('?')[0];
  if(!path.startsWith('/api/v1/') || request.method==='GET' || request.method==='HEAD' || request.method==='OPTIONS')return;
  // Revocation must remain available even after the enterprise subscription expires.
  if(path==='/api/v1/buyin-connection' && request.method==='DELETE')return;
  if(/^\/api\/v1\/(billing|platform-billing|platform|enterprise)(\/|$)/.test(path))return;
  if(/^\/api\/v1\/admin\/(users(?:\/|$)|ai-config$)/.test(path))return;
  if(/^\/api\/v1\/my\/(appeals|notifications)(\/|$)/.test(path))return;
  // Global SMTP is authenticated as platform governance, not a tenant subscription.
  if(/^\/api\/v1\/settings\/smtp(?:\/(?:verify|test))?$/.test(path))return;
  const user=await workspaceUser(request);
  if(user.isPlatformAdmin && (user.role==='platform_admin' || /^\/api\/v1\/buyin-(?:browser-login|collections)(?:\/|$)/.test(path)))return;
  // Stopping work must remain available after expiry.
  if(/\/generation-tasks\/[^/]+\/cancel$/.test(path))return;
  if(/\/fission-batches\/[^/]+\/control$/.test(path) && ['pause','stop'].includes((request.body as {action?:string})?.action??''))return;
  await withTransaction(async client=>{
    const account=await accountForWorkspace(client,user.workspaceId);
    if(!account)throw new HttpError(403,'BILLING_ACCOUNT_REQUIRED','请联系平台开通企业订阅');
    requireActive(account);
  });
}

// Direct upstream calls without a customer authorization are not exposed to billed tenants.
export async function commercialAccessGuard(request: FastifyRequest) {
  const path = request.url.split('?')[0];
  const directProofread = request.method === 'POST' && /^\/api\/v1\/fission-pipeline\/transcripts\/[^/]+\/proofread$/.test(path);
  const videoConfig = request.body as { configId?: unknown; model?: unknown } | undefined;
  const editsVideoConnection = request.method === 'PUT' && path === '/api/v1/fission-pipeline/video-config' &&
    (videoConfig?.configId !== undefined || videoConfig?.model !== undefined);
  const operatorTool = editsVideoConnection || path.startsWith('/api/v1/adflow/intelligence') || path.startsWith('/api/v1/system/') ||
    request.method !== 'GET' && (path === '/api/v1/settings/test' || path.startsWith('/api/v1/settings/api-credentials')) ||
    path.startsWith('/api/v1/ai-model-configs') && request.method !== 'GET' ||
    request.method !== 'GET' && ['/api/v1/fission-pipeline/config', '/api/v1/fission-pipeline/speech-test'].includes(path);
  if (!directProofread && !operatorTool) return;
  const user = await workspaceUser(request);
  const enrolled = (await query(`SELECT 1 FROM workspaces w JOIN billing_accounts a ON a.organization_id=w.organization_id WHERE w.id=$1`, [user.workspaceId]))?.rowCount;
  if (!enrolled && user.role === 'platform_admin' && process.env.NODE_ENV !== 'production' && process.env.BILLING_REQUIRE_ACCOUNT !== 'true') return;
  if (editsVideoConnection && user.role !== 'platform_admin') throw new HttpError(403, 'VIDEO_CONFIG_MANAGED', '普通用户只能修改视频时长和画幅');
  if (directProofread) return;
  await requirePlatformBillingOperator(user.id);
}
