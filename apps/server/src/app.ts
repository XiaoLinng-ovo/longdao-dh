import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerAuthRoutes } from './modules/auth/index.js';
import { registerCatalogRoutes } from './modules/catalog/index.js';
import { registerAssetRoutes } from './modules/assets.js';
import { registerVideoMaterialRoutes } from './modules/video-materials.js';
import { registerGenerationTaskRoutes } from './modules/generation-tasks.js';
import { registerCampaignRoutes } from './modules/campaigns.js';
import { registerAnalyticsRoutes } from './modules/analytics.js';
import { registerHealthRoutes } from './modules/health.js';
import { registerWorkspaceRoutes } from './modules/workspaces/index.js';
import { HttpError, workspaceUser } from './infrastructure/http.js';
import { fail } from './types.js';

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: true });

  const allowedOrigin = process.env.WEB_ORIGIN ?? 'http://127.0.0.1:4174';
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    if (!origin || origin === allowedOrigin) {
      if (origin) reply.header('access-control-allow-origin', origin);
      reply.header('access-control-allow-credentials', 'true');
      reply.header('access-control-allow-headers', 'Content-Type, X-Request-ID, Idempotency-Key');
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

  app.addHook('preHandler', async (request) => {
    const origin = request.headers.origin;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && origin && origin !== allowedOrigin) throw new HttpError(403, 'ORIGIN_DENIED');
    if (request.url.startsWith('/api/v1/')) await workspaceUser(request);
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
  void registerAuthRoutes(app);
  void registerWorkspaceRoutes(app);
  void registerCatalogRoutes(app);
  void registerAssetRoutes(app);
  void registerVideoMaterialRoutes(app);
  void registerGenerationTaskRoutes(app);
  void registerCampaignRoutes(app);
  void registerAnalyticsRoutes(app);

  return app;
}
