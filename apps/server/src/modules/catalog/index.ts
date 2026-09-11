import type { FastifyInstance } from 'fastify';
import { ok } from '../../types.js';
import { createProduct, listProducts } from './repository.js';
import { getSessionUser } from '../../infrastructure/session.js';
import { isDatabaseConfigured } from '../../infrastructure/postgres.js';

type ProductQuery = {
  page?: string;
  pageSize?: string;
  workspaceId?: string;
};

type ProductBody = {
  workspaceId?: string;
  brandId?: string;
  title?: string;
  categoryPath?: string[];
  metadata?: Record<string, unknown>;
};

function positiveInteger(value: string | undefined, fallback: number, maximum: number) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, maximum);
}

export async function registerCatalogRoutes(app: FastifyInstance) {
  app.get<{ Querystring: ProductQuery }>('/api/v1/products', async (request) => {
    const page = positiveInteger(request.query.page, 1, 10_000);
    const pageSize = positiveInteger(request.query.pageSize, 20, 100);

    const sessionUser = await getSessionUser(request);
    const workspaceId = isDatabaseConfigured() ? sessionUser?.workspaceId ?? undefined : request.query.workspaceId;
    const result = await listProducts({
      workspaceId,
      page,
      pageSize,
    });
    const items = result?.items ?? [];
    const total = result?.total ?? 0;
    return ok(request, {
      items,
      total,
      pageInfo: {
        page,
        pageSize,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
        hasNextPage: page * pageSize < total,
        hasPreviousPage: page > 1,
      },
    });
  });

  app.post<{ Body: ProductBody }>('/api/v1/products', async (request, reply) => {
    const body = request.body ?? {};
    const sessionUser = await getSessionUser(request);
    const workspaceId = isDatabaseConfigured() ? sessionUser?.workspaceId : body.workspaceId ?? request.headers['x-workspace-id'];
    if (typeof workspaceId !== 'string' || !workspaceId) {
      if (isDatabaseConfigured() && !sessionUser) {
        reply.code(401);
        return { data: null, error: { code: 'UNAUTHENTICATED', message: 'Authentication required' }, requestId: request.requestId };
      }
      reply.code(400);
      return { data: null, error: { code: 'WORKSPACE_REQUIRED', message: 'workspaceId is required' }, requestId: request.requestId };
    }
    if (typeof body.title !== 'string' || body.title.trim().length < 1 || body.title.length > 200) {
      reply.code(400);
      return { data: null, error: { code: 'INVALID_TITLE', message: 'title must be between 1 and 200 characters' }, requestId: request.requestId };
    }
    const product = await createProduct({ ...body, workspaceId, title: body.title.trim() });
    if (!product) {
      reply.code(503);
      return { data: null, error: { code: 'DATABASE_NOT_CONFIGURED', message: 'PostgreSQL is not configured' }, requestId: request.requestId };
    }
    reply.code(201);
    return ok(request, product);
  });
}
