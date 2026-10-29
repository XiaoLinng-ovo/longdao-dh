import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError, workspaceUser } from '../../infrastructure/http.js';
import { ok } from '../../types.js';
import { getCategories, getFilterOptions, getSyncStatus, resolveProductSelectionSource, searchProducts, syncProducts } from './service.js';
import { JuliangBaiyingProviderError } from './providers/juliang-baiying-provider.js';
import { DoubaoSearchProviderError } from './providers/doubao-search-provider.js';
import type { ProductSelectionSource } from './types.js';

type QueryValue = string | string[] | undefined;
type ProductSelectionQuery = {
  selectionMode?: QueryValue;
  page?: QueryValue;
  pageSize?: QueryValue;
  industry?: QueryValue;
  parentId?: QueryValue;
  categoryPath?: QueryValue;
  category?: QueryValue;
  subcategory?: QueryValue;
  leafCategory?: QueryValue;
  keyword?: QueryValue;
  leaderboard?: QueryValue;
  period?: QueryValue;
  gmvRange?: QueryValue;
  source?: QueryValue;
};
type SyncBody = { source?: string };

const firstValue = (value: QueryValue) => Array.isArray(value) ? value[0] : value;
const positiveInteger = (value: QueryValue, fallback: number, maximum: number) => {
  const parsed = Number(firstValue(value));
  return !Number.isInteger(parsed) || parsed < 1 ? fallback : Math.min(parsed, maximum);
};
const normalizeValue = (value: QueryValue) => {
  const normalized = firstValue(value)?.trim();
  return normalized && !normalized.startsWith('全部') ? normalized : undefined;
};
const parseList = (value: QueryValue) => {
  const rawValues = Array.isArray(value) ? value : value ? [value] : [];
  const values = rawValues.flatMap((item) => item.split(',')).map((item) => normalizeValue(item)).filter((item): item is string => Boolean(item));
  return values.length ? [...new Set(values)] : undefined;
};
const sourceOf = async (workspaceId: string, value: QueryValue): Promise<ProductSelectionSource> => {
  try {
    return await resolveProductSelectionSource(workspaceId, normalizeValue(value));
  } catch {
    throw new HttpError(400, 'INVALID_PRODUCT_SELECTION_SOURCE', 'source 仅支持 mock、juliang_baiying 或 doubao_search');
  }
};
const pageInfo = (page: number, pageSize: number, total: number) => {
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  return { page, pageSize, totalPages, hasNextPage: page < totalPages, hasPreviousPage: page > 1 };
};
const providerError = (error: unknown): HttpError => {
  if (error instanceof HttpError) return error;
  if (error instanceof DoubaoSearchProviderError) {
    const statusCode = error.code === 'NOT_CONFIGURED' || error.code === 'PLATFORM_UNAVAILABLE'
      ? 503
      : error.code === 'PLATFORM_UNAUTHORIZED'
        ? 401
        : error.code === 'PLATFORM_RATE_LIMITED'
          ? 429
          : 502;
    const httpError = new HttpError(statusCode, error.code, error.message);
    if (error.requestId) Object.assign(httpError, { requestId: error.requestId });
    return httpError;
  }
  if (error instanceof JuliangBaiyingProviderError) {
    const statusCode = error.code === 'NOT_CONFIGURED' || error.code === 'PLATFORM_UNAVAILABLE'
      ? 503
      : error.code === 'PLATFORM_UNAUTHORIZED'
        ? 401
        : error.code === 'PLATFORM_NOT_FOUND'
          ? 404
          : error.code === 'PLATFORM_RATE_LIMITED'
            ? 429
            : 502;
    const httpError = new HttpError(statusCode, error.code, error.message);
    if (error.requestId) Object.assign(httpError, { requestId: error.requestId });
    return httpError;
  }
  const message = error instanceof Error ? error.message : '选品数据源请求失败';
  return new HttpError(message.includes('尚未配置') ? 503 : 502, message.includes('尚未配置') ? 'PRODUCT_SELECTION_SOURCE_NOT_CONFIGURED' : 'PRODUCT_SELECTION_PROVIDER_ERROR', message);
};
const withProviderErrors = async <T>(operation: () => Promise<T>): Promise<T> => {
  try { return await operation(); } catch (error) { throw providerError(error); }
};

export async function registerProductSelectionRoutes(app: FastifyInstance) {
  app.get<{ Querystring: ProductSelectionQuery }>('/api/v1/product-selection/categories', async (request) => {
    const user = await workspaceUser(request);
    const source = await sourceOf(user.workspaceId, request.query.source);
    const tree = await withProviderErrors(() => getCategories({ workspaceId: user.workspaceId, industry: normalizeValue(request.query.industry), parentId: normalizeValue(request.query.parentId), source }));
    const flatten = (items: typeof tree): typeof tree => items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
    const nodes = flatten(tree);
    const unique = (level: typeof tree[number]['level']) => [...new Map(nodes.filter((item) => item.level === level).map((item) => [item.id, item])).values()];
    const toOption = (item: (typeof nodes)[number]) => ({ id: item.id, value: item.id, label: item.name, count: item.productCount, parentId: item.parentId, level: item.level });
    return ok(request, { items: tree, industries: unique('industry').map(toOption), categories: unique('category').map(toOption), subcategories: unique('subcategory').map(toOption), leafCategories: unique('leaf').map(toOption), source, syncedAt: new Date().toISOString() });
  });

  app.get<{ Querystring: ProductSelectionQuery }>('/api/v1/product-selection/filter-options', async (request) => {
    const user = await workspaceUser(request);
    const source = await sourceOf(user.workspaceId, request.query.source);
    return ok(request, await withProviderErrors(() => getFilterOptions({ workspaceId: user.workspaceId, industry: normalizeValue(request.query.industry), categoryPath: parseList(request.query.categoryPath), source })));
  });

  const listHandler = async (request: FastifyRequest<{ Querystring: ProductSelectionQuery }>) => {
    const user = await workspaceUser(request);
    const page = positiveInteger(request.query.page, 1, 10_000);
    const pageSize = positiveInteger(request.query.pageSize, 20, 100);
    const source = await sourceOf(user.workspaceId, request.query.source);
    const result = await withProviderErrors(() => searchProducts({ selectionMode: firstValue(request.query.selectionMode) === 'merchant' ? 'merchant' : 'creator', workspaceId: user.workspaceId, page, pageSize, industry: normalizeValue(request.query.industry), categoryPath: parseList(request.query.categoryPath),
      category: normalizeValue(request.query.category), subcategory: normalizeValue(request.query.subcategory), leafCategory: normalizeValue(request.query.leafCategory),
      keyword: normalizeValue(request.query.keyword), leaderboard: normalizeValue(request.query.leaderboard), period: normalizeValue(request.query.period), gmvRange: normalizeValue(request.query.gmvRange), source }));
    return ok(request, { ...result, pageInfo: result.pageInfo ?? pageInfo(result.page, result.pageSize, result.total) });
  };

  app.get<{ Querystring: ProductSelectionQuery }>('/api/v1/product-selection/products', listHandler);
  app.get<{ Querystring: ProductSelectionQuery }>('/api/v1/product-selection', listHandler);
  app.post<{ Querystring: ProductSelectionQuery; Body: SyncBody }>('/api/v1/product-selection/sync', async (request) => {
    const user = await workspaceUser(request);
    const source = await sourceOf(user.workspaceId, request.body?.source ?? request.query.source);
    return ok(request, await withProviderErrors(() => syncProducts({ workspaceId: user.workspaceId, source })));
  });
  app.get<{ Querystring: ProductSelectionQuery }>('/api/v1/product-selection/sync/status', async (request) => {
    const user = await workspaceUser(request);
    return ok(request, await getSyncStatus(user.workspaceId, await sourceOf(user.workspaceId, request.query.source)));
  });
}
