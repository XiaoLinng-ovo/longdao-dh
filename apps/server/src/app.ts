import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerAuthRoutes } from './modules/auth/index.js';
import { registerCatalogRoutes } from './modules/catalog/index.js';
import { registerCatalogExtendedRoutes } from './modules/catalog-extended/index.js';
import { registerPlatformConnectionRoutes } from './modules/platform-connections.js';
import { registerAssetRoutes } from './modules/assets.js';
import { registerVideoMaterialRoutes } from './modules/video-materials.js';
import { registerGenerationTaskRoutes } from './modules/generation-tasks.js';
import { registerCampaignRoutes } from './modules/campaigns.js';
import { registerAnalyticsRoutes } from './modules/analytics.js';
import { registerAnalyticsViewRoutes } from './modules/analytics-views.js';
import { registerPromptRoutes } from './modules/prompts.js';
import { registerAiCostRoutes } from './modules/ai-cost.js';
import { registerRbacRoutes } from './modules/rbac/index.js';
import { registerReviewRoutes } from './modules/reviews.js';
import { registerWorkflowRoutes } from './modules/workflows.js';
import { registerHealthRoutes } from './modules/health.js';
import { registerSystemRoutes } from './modules/system.js';
import { registerContractRoutes } from './modules/contracts.js';
import { registerWorkspaceRoutes } from './modules/workspaces/index.js';
import { registerOpenApiRoutes } from './modules/openapi.js';
import { HttpError, workspaceUser } from './infrastructure/http.js';
import { hasSessionCookie, readCsrfCookie, CSRF_HEADER } from './infrastructure/session.js';
import { idempotencyOnSend, idempotencyPreHandler } from './infrastructure/idempotency.js';
import { fail } from './types.js';

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: true });

  const allowedOrigin = process.env.WEB_ORIGIN ?? 'http://127.0.0.1:4174';
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    if (!origin || origin === allowedOrigin) {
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
      if (origin !== allowedOrigin) throw new HttpError(403, 'ORIGIN_DENIED');
    } else if (referer) {
      const refererOrigin = (() => {
        try { return new URL(referer).origin; } catch { return null; }
      })();
      if (refererOrigin && refererOrigin !== allowedOrigin) throw new HttpError(403, 'REFERER_DENIED');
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

  app.setNotFoundHandler((request, reply) =>
    fail(request, reply, 404, 'NOT_FOUND'));

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) return fail(request, reply, error.statusCode, error.code, error.message);
    const known = error as { validation?: unknown; statusCode?: number };
    if (known.validation) return fail(request, reply, 400, 'INVALID_REQUEST');
    if (known.statusCode === 400 || known.statusCode === 413) return fail(request, reply, known.statusCode, 'INVALID_REQUEST');
    request.log.error(error);
    return fail(request, reply, 500, 'INTERNAL_ERROR');
  });

  void registerHealthRoutes(app);
  void registerSystemRoutes(app);
  void registerContractRoutes(app);
  void registerAuthRoutes(app);
  void registerWorkspaceRoutes(app);
  void registerCatalogRoutes(app);
  void registerCatalogExtendedRoutes(app);
  void registerPlatformConnectionRoutes(app);
  void registerAssetRoutes(app);
  void registerVideoMaterialRoutes(app);
  void registerGenerationTaskRoutes(app);
  void registerCampaignRoutes(app);
  void registerAnalyticsRoutes(app);
  void registerAnalyticsViewRoutes(app);
  void registerPromptRoutes(app);
  void registerAiCostRoutes(app);
  void registerRbacRoutes(app);
  void registerReviewRoutes(app);
  void registerWorkflowRoutes(app);
  void registerOpenApiRoutes(app);

  return app;
}
