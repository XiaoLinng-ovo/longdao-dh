import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, createHttpClient } from './http-client';
import { createPlatformDataClient, type PlatformDataClient } from './platform-data-client';
import type { MockApi } from '../mock-api';
import type { Product } from '../../features/workspace/types';

const okResponse = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });

describe('createHttpClient', () => {
  it('normalizes envelope errors and preserves request metadata', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(okResponse({
      error: { code: 'AUTH_REQUIRED', message: '请先登录', details: { path: '/api/v1/products' } },
      requestId: 'server-rid-1',
    }, {
      status: 401,
      headers: { 'x-longdao-request-id': 'server-rid-1' },
    })) as unknown as typeof fetch;
    const client = createHttpClient({ baseUrl: 'https://api.example.com', fetchImpl, requestIdFactory: () => 'client-rid-1' });

    await expect(client.request('/api/v1/products')).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 401,
      code: 'AUTH_REQUIRED',
      message: '请先登录',
      requestId: 'server-rid-1',
      details: { path: '/api/v1/products' },
    });
  });

  it('normalizes invalid JSON failures with a fallback request id', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502 })) as unknown as typeof fetch;
    const client = createHttpClient({ baseUrl: 'https://api.example.com', fetchImpl, requestIdFactory: () => 'rid-invalid' });

    await expect(client.request('/health')).rejects.toEqual(expect.objectContaining<ApiRequestError>({
      name: 'ApiRequestError',
      status: 502,
      code: 'BAD_GATEWAY',
      message: '<html>bad gateway</html>',
      requestId: 'rid-invalid',
    }));
  });
});

describe('createPlatformDataClient resource mapping', () => {
  it('maps the legacy products resource into the platform data method map', async () => {
    const expectedProduct: Product = {
      id: 'p1',
      name: '黄皮腮红',
      category: '美妆',
      subcategory: '腮红',
      leafCategory: '黄皮腮红',
      gmv: 100000,
      growth: 0.1,
      conversionRate: 0.05,
      sales: 20,
    };
    const legacyApi = {
      products: { list: vi.fn().mockResolvedValue([expectedProduct]) },
      videos: { list: vi.fn().mockResolvedValue([]) },
      content: { generate: vi.fn() },
      campaigns: { save: vi.fn(), launch: vi.fn(), list: vi.fn().mockResolvedValue([]) },
      assets: { list: vi.fn().mockResolvedValue([]) },
      generationTasks: { list: vi.fn().mockResolvedValue([]) },
      analytics: { get: vi.fn() },
      finance: { get: vi.fn() },
      dashboard: { get: vi.fn() },
    } as unknown as MockApi;
    const client = createPlatformDataClient({
      apiMode: 'mock',
      baseUrl: 'https://irrelevant.example.com',
      apiClient: legacyApi,
    });

    const result = await client.products.list({ categoryPath: [], leaderboard: 'rank', period: '30d', keyword: '腮红', priceRange: '全部GMV' });

    expect(legacyApi.products.list).toHaveBeenCalledWith(expect.objectContaining({ keyword: '腮红' }));
    expect(result).toEqual([expectedProduct]);
  });
});
