import type { FastifyRequest } from 'fastify';
import { workspaceUser, HttpError } from '../../infrastructure/http.js';
import { query } from '../../infrastructure/postgres.js';
import { requirePlatformBillingOperator } from './service.js';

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
  if (directProofread) throw new HttpError(403, 'BILLING_PROOFREAD_NOT_AVAILABLE', '商业版暂不开放重复 AI 核查；分析任务已包含首次核查，可直接人工修改并确认文字');
  await requirePlatformBillingOperator(user.id);
}
