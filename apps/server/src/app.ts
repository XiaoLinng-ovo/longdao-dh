import { registerVideoDownloadRoutes } from './modules/video-downloads.js';
import { registerFissionPipelineRoutes } from './modules/fission-pipeline.js';
import { registerFissionBatchRoutes } from './modules/fission-batches.js';
import { registerOriginalFissionRoutes } from './modules/fission-original.js';
import { registerRecreationSessionRoutes } from './modules/recreation-sessions.js';
import { randomUUID } from 'node:crypto';
import { StorageOperationError } from './infrastructure/storage-errors.js';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerAuthRoutes } from './modules/auth/index.js';
import { registerCatalogRoutes } from './modules/catalog/index.js';
import { registerCatalogExtendedRoutes } from './modules/catalog-extended/index.js';
import { registerPlatformConnectionRoutes } from './modules/platform-connections.js';
import { registerAdAccountRoutes } from './modules/ad-accounts.js';
import { registerAssetRoutes } from './modules/assets.js';
import { registerVideoMaterialRoutes } from './modules/video-materials.js';
import { registerVideoFavoriteRoutes } from './modules/video-favorites.js';
import { registerGenerationTaskRoutes } from './modules/generation-tasks.js';
import { registerCampaignRoutes } from './modules/campaigns.js';
import { registerAdflowIntelligenceRoutes } from './modules/adflow-intelligence.js';
import { registerAnalyticsRoutes } from './modules/analytics.js';
import { registerAnalyticsViewRoutes } from './modules/analytics-views.js';
import { registerPromptRoutes } from './modules/prompts.js';
import { registerAiModelRoutes } from './modules/ai-models.js';
import { registerAiCostRoutes } from './modules/ai-cost.js';
import { registerRbacRoutes } from './modules/rbac/index.js';
import { registerReviewRoutes } from './modules/reviews.js';
import { registerWorkflowRoutes } from './modules/workflows.js';
import { registerHealthRoutes } from './modules/health.js';
import { registerSystemRoutes } from './modules/system.js';
import { registerContractRoutes } from './modules/contracts.js';
import { registerWorkspaceRoutes } from './modules/workspaces/index.js';
import { registerOrganizationRoutes } from './modules/organizations/index.js';
import { registerWorkspaceMemberRoutes } from './modules/workspace-members.js';
import { registerOpenApiRoutes } from './modules/openapi.js';
import { registerProductSelectionRoutes } from './modules/product-selection/index.js';
import { registerBuyinCollectionRoutes } from './modules/buyin-collections.js';
import { registerSettingsRoutes } from './modules/settings/index.js';
import { registerPlatformAdminRoutes } from './modules/platform-admin.js';
import { HttpError, workspaceUser } from './infrastructure/http.js';
import { hasSessionCookie, readCsrfCookie, CSRF_HEADER } from './infrastructure/session.js';
import { idempotencyOnSend, idempotencyPreHandler } from './infrastructure/idempotency.js';
import { fail } from './types.js';
import { registerBillingRoutes } from './modules/billing/index.js';
import { commercialAccessGuard } from './modules/billing/access.js';
import { createWebOriginPolicy } from './infrastructure/web-origins.js';
import { registerTaskFailureHttpLogging } from './infrastructure/task-failure-http.js';

export function buildApp({ downloadFissionProductImage }: { downloadFissionProductImage?: Parameters<typeof registerFissionBatchRoutes>[1] } = {}): FastifyInstance {
  const app = Fastify({ logger: true });
  registerTaskFailureHttpLogging(app);

  const configuredOrigins = (process.env.WEB_ORIGIN ?? 'http://127.0.0.1:4174')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  // In local development Vite may choose a different free loopback port.
  // Production remains restricted to explicit configured origins.
  const isLocalDevelopmentOrigin = (origin: string): boolean => {
    if (process.env.NODE_ENV === 'production') return false;
    try {
      const url = new URL(origin);
      return url.origin === origin && url.protocol === 'http:' && Boolean(url.port)
        && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    } catch { return false; }
  };
  // In local development the same app is reachable through both localhost and 127.0.0.1.
  const allowedOrigins = process.env.NODE_ENV === 'production'
    ? configuredOrigins
    : Array.from(new Set([
        ...configuredOrigins,
        'http://127.0.0.1:5173',
        'http://localhost:5173',
        'http://127.0.0.1:4174',
        'http://localhost:4174',
        'http://127.0.0.1:4173',
        'http://localhost:4173',
      ]));
  const isConfiguredOrigin = createWebOriginPolicy(allowedOrigins);
  const isAllowedOrigin = (origin: string) => isConfiguredOrigin(origin) || isLocalDevelopmentOrigin(origin);
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    if (!origin || isAllowedOrigin(origin)) {
      if (origin) reply.header('access-control-allow-origin', origin);
      reply.header('access-control-allow-credentials', 'true');
      reply.header('access-control-allow-headers', 'Content-Type, X-Request-ID, Idempotency-Key, X-CSRF-Token');
      reply.header('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    }
    if (request.method === 'OPTIONS') return reply.code(204).send();
  });

  app.addHook('onRequest', async (request, reply) => {
    const incoming = request.headers['x-request-id'];
    request.requestId = typeof incoming === 'string' && incoming.length <= 128
      ? incoming
      : randomUUID();
    reply.header('x-request-id', request.requestId);
  });

  app.addHook('preHandler', idempotencyPreHandler);
  app.addHook('onSend', idempotencyOnSend);

  app.addHook('preValidation', async (request) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;

    const origin = request.headers.origin;
    const referer = request.headers.referer;

    if (origin) {
      if (!isAllowedOrigin(origin)) throw new HttpError(403, 'ORIGIN_DENIED');
    } else if (referer) {
      const refererOrigin = (() => {
        try { return new URL(referer).origin; } catch { return null; }
      })();
      if (refererOrigin && !isAllowedOrigin(refererOrigin)) throw new HttpError(403, 'REFERER_DENIED');
    } else if (hasSessionCookie(request)) {
      const headerToken = request.headers[CSRF_HEADER];
      const cookieToken = readCsrfCookie(request);
      const headerValue = Array.isArray(headerToken) ? headerToken[0] : headerToken;
      if (typeof headerValue !== 'string' || !cookieToken || headerValue !== cookieToken) {
        throw new HttpError(403, 'CSRF_TOKEN_INVALID', 'A valid CSRF token is required for cookie-authenticated write requests without an Origin or Referer header.');
      }
    }
  });

  app.addHook('preHandler', async (request) => {
    if (request.url.startsWith('/api/v1/') && request.url !== '/api/v1/openapi.json') await workspaceUser(request);
  });
  app.addHook('preHandler', commercialAccessGuard);

  app.setNotFoundHandler((request, reply) =>
    fail(request, reply, 404, 'NOT_FOUND'));

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) return fail(request, reply, error.statusCode, error.code, error.message);
    if (error instanceof StorageOperationError) { request.log.error(error); return fail(request, reply, error.statusCode, error.code, error.message); }
    const databaseError = error as { code?: string; message?: string };
    if (databaseError.code === 'P0001') {
      if (databaseError.message === 'VIDEO_GENERATION_QUOTA_EXCEEDED') return fail(request, reply, 429, databaseError.message, '成功视频与进行中任务已达到三次额度，失败任务会释放名额');
      if (databaseError.message === 'VIDEO_GENERATION_DISABLED') return fail(request, reply, 403, databaseError.message, '管理员已关闭视频生成权限');
      if (databaseError.message === 'VIDEO_TRIAL_DURATION_INVALID') return fail(request, reply, 400, databaseError.message, '普通账号只能生成 5 秒视频');
      if (databaseError.message === 'VIDEO_TRIAL_ALREADY_COMPLETED') return fail(request, reply, 409, databaseError.message, '成功任务不能重复生成');
    }
    const known = error as { validation?: unknown; statusCode?: number };
    if (known.validation) return fail(request, reply, 400, 'INVALID_REQUEST');
    if (known.statusCode === 400 || known.statusCode === 413) return fail(request, reply, known.statusCode, 'INVALID_REQUEST');
    request.log.error(error);
    return fail(request, reply, 500, 'INTERNAL_ERROR');
  });

  void registerHealthRoutes(app);
  void registerVideoFavoriteRoutes(app);
  void registerSystemRoutes(app);
  void registerContractRoutes(app);
  void registerAuthRoutes(app);
  void registerBillingRoutes(app);
  void registerWorkspaceRoutes(app);
  void registerOrganizationRoutes(app);
  void registerWorkspaceMemberRoutes(app);
  void registerCatalogRoutes(app);
  void registerProductSelectionRoutes(app);
  void registerBuyinCollectionRoutes(app);
  void registerCatalogExtendedRoutes(app);
  void registerPlatformConnectionRoutes(app);
  void registerAdAccountRoutes(app);
  void registerAssetRoutes(app);
  void registerVideoMaterialRoutes(app);
  void registerVideoDownloadRoutes(app);
  void registerGenerationTaskRoutes(app);
  void registerFissionPipelineRoutes(app);
  void registerFissionBatchRoutes(app, downloadFissionProductImage);
  void registerOriginalFissionRoutes(app, downloadFissionProductImage);
  void registerRecreationSessionRoutes(app);
  void registerCampaignRoutes(app);
  void registerAdflowIntelligenceRoutes(app);
  void registerAnalyticsRoutes(app);
  void registerAnalyticsViewRoutes(app);
  void registerPromptRoutes(app);
  void registerAiCostRoutes(app);
  void registerAiModelRoutes(app);
  void registerRbacRoutes(app);
  void registerReviewRoutes(app);
  void registerWorkflowRoutes(app);
  void registerOpenApiRoutes(app);
  void registerSettingsRoutes(app);
  void registerPlatformAdminRoutes(app);

  return app;
}



