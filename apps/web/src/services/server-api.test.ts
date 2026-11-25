import { describe, expect, it, vi } from 'vitest';
import { createServerApi, createServerAuth } from './server-api';
import { productSelectionSourceOverride } from './api-config';

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
  } as Response;
}

describe('createServerAuth', () => {
  it('does not accept the retired creator role from a stale server response', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: { id: 'legacy', email: 'legacy@example.test', displayName: 'Legacy', workspaceId: 'ws-1', role: 'creator' },
      error: null,
    }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(auth.me()).resolves.toMatchObject({ role: null });
  });
  it('maps the user returned by /api/auth/login without a second /me request', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: { user: { id: 'u1', email: 'admin@longdao.local', displayName: 'Admin', role: 'platform_admin' }, workspaceId: 'ws-1' },
      error: null,
    }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test/', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.login('admin@longdao.local', 'secret')).resolves.toEqual({
      id: 'u1', email: 'admin@longdao.local', displayName: 'Admin', workspaceId: 'ws-1', role: 'platform_admin',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('registers an account and maps the created workspace session', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: { user: { id: 'u3', email: 'new@longdao.local', displayName: '新团队', role: 'brand_operator' }, workspaceId: 'ws-10' },
      error: null,
    }, 200, { 'x-csrf-token': 'csrf-register' }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.register({ email: 'new@longdao.local', password: 'password123', verificationCode: '123456', invitationCode: 'INVITE-2026', displayName: '新团队', workspaceName: '新团队空间' })).resolves.toEqual({
      id: 'u3', email: 'new@longdao.local', displayName: '新团队', workspaceId: 'ws-10', role: 'brand_operator',
    });
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/auth/register', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'new@longdao.local', password: 'password123', verificationCode: '123456', invitationCode: 'INVITE-2026', displayName: '新团队', workspaceName: '新团队空间' }),
    }));
  });

  it('requests a registration email verification code', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: { sent: true, expiresInSeconds: 600, retryAfterSeconds: 60 },
      error: null,
    }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.sendRegistrationEmailCode('new@longdao.local', 'INVITE-2026')).resolves.toEqual({
      sent: true, expiresInSeconds: 600, retryAfterSeconds: 60,
    });
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/auth/register/email-code', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'new@longdao.local', invitationCode: 'INVITE-2026' }),
    }));
  });

  it('uses login workspace and role returned by the login response', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: { user: { id: 'u2', email: 'operator@longdao.local', displayName: 'Operator', role: 'brand_operator' }, workspaceId: 'ws-9' },
      error: null,
    }));

    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.login('operator@longdao.local', 'secret')).resolves.toMatchObject({
      workspaceId: 'ws-9', role: 'brand_operator',
    });
  });
  it('保存登录响应中的 CSRF token，并在退出请求中自动携带', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: { user: { id: 'u1', email: 'admin@longdao.local', displayName: 'Admin', role: 'platform_admin' }, workspaceId: null },
        error: null,
      }, 200, { 'x-csrf-token': 'csrf-a' }))
      .mockResolvedValueOnce(jsonResponse({ data: { loggedOut: true }, error: null }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await auth.login('admin@longdao.local', 'secret');
    await auth.logout();

    const [, logoutInit] = fetchMock.mock.calls[1];
    expect(new Headers(logoutInit?.headers).get('x-csrf-token')).toBe('csrf-a');
  });

  it('退出成功后清理旧 CSRF token，不会带到另一个账号的登录请求', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: { user: { id: 'u1', email: 'admin@longdao.local', displayName: 'Admin', role: 'platform_admin' }, workspaceId: null },
        error: null,
      }, 200, { 'x-csrf-token': 'csrf-a' }))
      .mockResolvedValueOnce(jsonResponse({ data: { loggedOut: true }, error: null }))
      .mockResolvedValueOnce(jsonResponse({
        data: { user: { id: 'u2', email: 'operator@longdao.local', displayName: 'Operator', role: 'brand_operator' }, workspaceId: null },
        error: null,
      }, 200, { 'x-csrf-token': 'csrf-b' }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await auth.login('admin@longdao.local', 'secret');
    await auth.logout();
    await auth.login('operator@longdao.local', 'secret');

    const [, secondLoginInit] = fetchMock.mock.calls[2];
    expect(new Headers(secondLoginInit?.headers).get('x-csrf-token')).toBeNull();
  });

  it('rejects login when the server returns an error envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: null,
      error: { message: '账号已禁用，请联系管理员。' },
    }, 200));

    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.login('admin@longdao.local', 'secret')).rejects.toThrow('账号已禁用，请联系管理员。');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns null from me when the server responds with 401', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: null,
      error: { message: '未登录。' },
    }, 401));

    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(auth.me()).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/auth/me', { credentials: 'include' });
  });
});

describe('createServerApi workspace header', () => {
  it('adds the current workspace id as a request header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [] }, error: null }));
    const api = createServerApi({
      baseUrl: 'https://api.longdao.test',
      fetchImpl: fetchMock as unknown as typeof fetch,
      getWorkspaceId: () => 'ws-21',
    });

    await api.workspaces.list();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/workspaces');
    expect(new Headers(init?.headers).get('x-workspace-id')).toBe('ws-21');
  });

  it('does not add the workspace header when no workspace is selected', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [] }, error: null }));
    const api = createServerApi({
      baseUrl: 'https://api.longdao.test',
      fetchImpl: fetchMock as unknown as typeof fetch,
      getWorkspaceId: () => null,
    });

    await api.workspaces.list();

    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init?.headers).has('x-workspace-id')).toBe(false);
  });
});

describe('createServerApi AI model connection test', () => {
  it('tests the saved configuration by id without sending its API key from the browser', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        provider: 'openai-compatible', durationMs: 128, model: 'deepseek-chat', modelAvailable: true, modelCount: 4,
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(api.aiModels.testConnection('config-1')).resolves.toMatchObject({ modelAvailable: true, durationMs: 128 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/ai-model-configs/config-1/test-connection');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{}');
  });

  it('preserves the backend timeout diagnostic instead of replacing it with a generic request error', async () => {
    const message = '连接超时（10 秒），请检查接口地址、网络出口或代理设置：https://models.example.test/v1/models';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: null,
      error: { code: 'AI_MODEL_TEST_TIMEOUT', message },
    }, 504));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(api.aiModels.testConnection('config-1')).rejects.toMatchObject({
      name: 'ServerApiError',
      message,
      code: 'AI_MODEL_TEST_TIMEOUT',
      status: 504,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('createServerApi product selection mapping', () => {
  it('maps categories value/label options and preserves four-level parent links', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        industries: [{ value: 'industry-office', label: '办公', level: 'industry', count: 160 }],
        categories: [{ value: 'category-device', label: '办公设备', level: 'category', parentId: 'industry-office', productCount: 80 }],
        subcategories: [{ value: 'subcategory-projector', label: '投影机类', level: 'subcategory', parentId: 'category-device', productCount: 20 }],
        leafCategories: [{ value: 'leaf-projector', label: '投影机', level: 'leaf', parentId: 'subcategory-projector', productCount: 20 }],
        source: 'mock',
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const result = await api.productSelection.categories();

    expect(result.industries[0]).toMatchObject({ id: 'industry-office', name: '办公', count: 160, level: 'industry' });
    expect(result.categories[0]).toMatchObject({ id: 'category-device', name: '办公设备', parentId: 'industry-office', count: 80 });
    expect(result.subcategories[0]).toMatchObject({ id: 'subcategory-projector', name: '投影机类', parentId: 'category-device', count: 20 });
    expect(result.leafCategories[0]).toMatchObject({ id: 'leaf-projector', name: '投影机', parentId: 'subcategory-projector', count: 20 });
  });

  it('requests products with the four-level category path and maps four-level records', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        items: [{
          id: 'product-1',
          title: '办公投影机',
          rank: 21,
          metadata: { rank: 3, sourceRank: 3 },
          categoryPath: ['办公', '办公设备', '投影机类', '投影机'],
          metrics: { gmv: 120000, sales: 30, score: 88 },
        }],
        total: 1,
        pageInfo: { page: 1, pageSize: 20, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
        source: 'mock',
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const result = await api.productSelection.list({
      industry: '办公',
      categoryPath: ['办公', '办公设备', '投影机类', '投影机'],
      leaderboard: 'rank',
      period: '7d',
      keyword: '',
      priceRange: '全部GMV',
      page: 1,
      pageSize: 20,
    });

    expect(result.items[0]).toMatchObject({
      id: 'product-1',
      category: '办公设备',
      subcategory: '投影机类',
      leafCategory: '投影机',
      gmv: 120000,
      sales: 30,
      score: 88,
      metadata: { rank: 21, sourceRank: 3 },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.longdao.test/api/v1/product-selection/products?industry=%E5%8A%9E%E5%85%AC&categoryPath=%E5%8A%9E%E5%85%AC%2C%E5%8A%9E%E5%85%AC%E8%AE%BE%E5%A4%87%2C%E6%8A%95%E5%BD%B1%E6%9C%BA%E7%B1%BB%2C%E6%8A%95%E5%BD%B1%E6%9C%BA&leaderboard=rank&period=7d${productSelectionSourceOverride ? `&source=${encodeURIComponent(productSelectionSourceOverride)}` : ''}&page=1&pageSize=20`,
      { credentials: 'include' },
    );
  });
});

describe('createServerApi list query mapping', () => {
  it('maps product filters and pagination to /api/v1/products', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [] }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const listProducts = api.products.list as unknown as (input: Record<string, unknown>) => Promise<unknown[]>;
    await listProducts({
      categoryPath: ['美妆', '面膜'],
      leaderboard: 'gmv',
      period: '30d',
      keyword: '口红',
      priceRange: '100-200',
      page: 3,
      pageSize: 10,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.longdao.test/api/v1/products?categoryPath=%E7%BE%8E%E5%A6%86%2C%E9%9D%A2%E8%86%9C&leaderboard=gmv&period=30d&keyword=%E5%8F%A3%E7%BA%A2&priceRange=100-200&page=3&pageSize=10',
      { credentials: 'include' },
    );
  });

  it('maps video filters to /api/v1/video-materials and omits placeholder platform', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [] }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const listVideos = api.videos.list as unknown as (input: Record<string, unknown>) => Promise<unknown[]>;
    await listVideos({
      keyword: '防晒',
      platform: '抖音',
      sort: 'views',
      favoriteOnly: true,
      reviewStatus: 'pending',
      page: 2,
      pageSize: 15,
      period: '近30天',
      creatorLevel: '头部达人',
      duration: '60-180',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.longdao.test/api/v1/video-materials?keyword=%E9%98%B2%E6%99%92&platform=%E6%8A%96%E9%9F%B3&sort=views&duration=60-180&period=%E8%BF%9130%E5%A4%A9&creatorLevel=%E5%A4%B4%E9%83%A8%E8%BE%BE%E4%BA%BA&reviewStatus=pending&page=2&pageSize=15',
      { credentials: 'include' },
    );

    await listVideos({ keyword: '', platform: '全部平台', sort: 'rank', favoriteOnly: false });
    const [placeholderUrl] = fetchMock.mock.calls[1] as [string];
    const query = new URL(placeholderUrl).searchParams;
    expect(query.has('platform')).toBe(false);
    expect(query.has('sort')).toBe(false);
    expect(query.has('favoriteOnly')).toBe(false);
  });

  it('serializes all selected product ids for video material queries', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [] }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await (api.videos.list as unknown as (input: Record<string, unknown>) => Promise<unknown[]>)(
      { productIds: ['product-a', 'product-b'] },
    );

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(new URL(url).searchParams.get('productIds')).toBe('product-a,product-b');
  });

  it('sorts the complete video result across pages and keeps unknown scores last', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: { includeLegacyCatalogue: false, items: [
        { id: 'low', title: 'Low', views: 100000, score: 62, metadata: {} },
        { id: 'unknown', title: 'Unknown', views: 200000, score: null, metadata: {} },
      ], pageInfo: { hasNextPage: true } }, error: null }))
      .mockResolvedValueOnce(jsonResponse({ data: { includeLegacyCatalogue: false, items: [
        { id: 'high', title: 'High', views: 100000, score: 94, metadata: {} },
      ], pageInfo: { hasNextPage: false } }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const items = await api.videos.list({ sort: 'rank', period: '近7天' } as never);
    expect(items.map((item) => item.id)).toEqual(['high', 'low', 'unknown']);
    expect(items[2].score).toBeUndefined();
    for (const [url] of fetchMock.mock.calls) expect(new URL(url).searchParams.get('period')).toBe('近7天');
  });

  it('sorts collected conversion intervals by their valid lower bound, not malformed source percentages', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { includeLegacyCatalogue: false, items: [
      { id: 'invalid', title: 'Invalid', conversionRate: 12866, metadata: { collectionFormat: 'buyin-csv-v1', conversionBounds: null } },
      { id: 'lower', title: 'Lower', conversionRate: 3, metadata: { collectionFormat: 'buyin-csv-v1', conversionBounds: { low: 2.5 } } },
      { id: 'higher', title: 'Higher', conversionRate: 12, metadata: { collectionFormat: 'buyin-csv-v1', conversionBounds: { low: 10 } } },
    ] }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const items = await api.videos.list({ sort: 'conversion', period: '全部周期' } as never);
    expect(items.map((item) => item.id)).toEqual(['higher', 'lower', 'invalid']);
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.has('period')).toBe(false);
  });
  it('filters imported 百应 materials by the selected product instead of returning the whole library', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [] }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const listVideos = api.videos.list as unknown as (input: Record<string, unknown>) => Promise<Array<{ productId: string }>>;

    const pillowVideos = await listVideos({ productIds: ['3787212783536439753'] });
    expect(pillowVideos.length).toBeGreaterThan(0);
    expect(new Set(pillowVideos.map((item) => item.productId))).toEqual(new Set(['buyin-product-3787212783536439753']));

    const unrelatedVideos = await listVideos({ productIds: ['headphone-product-id'] });
    expect(unrelatedVideos).toEqual([]);
  });

  it('preserves the product mapping error code returned by the backend', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: null,
      error: { code: 'PRODUCT_SELECTION_MAPPING_REQUIRED', message: '当前选品商品尚未关联平台商品' },
    }, 409));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    await expect((api.videos.list as unknown as (input: Record<string, unknown>) => Promise<unknown[]>)(
      { productIds: ['mock-product-1-1'] },
    )).rejects.toMatchObject({
      name: 'ServerApiError',
      code: 'PRODUCT_SELECTION_MAPPING_REQUIRED',
      status: 409,
      message: '当前选品商品尚未关联平台商品',
    });
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(new URL(url).searchParams.get('productIds')).toBe('mock-product-1-1');
    expect(new URL(url).searchParams.get('productIds')).not.toBe('p1');
    expect(new URL(url).searchParams.get('productIds')).not.toBe('v1');
  });

  it('does not send generation task mock options to the backend', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [] }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await api.generationTasks.list({
      status: 'queued',
      page: 2,
      pageSize: 5,
      fail: false,
      empty: true,
      latencyMs: 1500,
    });

    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/generation-tasks?status=queued&page=2&pageSize=5');
    expect(url).not.toContain('fail');
    expect(url).not.toContain('empty');
    expect(url).not.toContain('latencyMs');
  });
});

describe('createServerApi generation tasks and analytics export', () => {
  function textResponse(body: string, status = 200): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
    } as unknown as Response;
  }

  it('fetches a single generation task by id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        id: 't1', workspaceId: 'ws-1', type: 'batch-fission', status: 'queued', progress: 25,
        idempotencyKey: 'k1', productId: null, videoId: null, parameters: {},
        createdAt: '2026-01-10T00:00:00.000Z', updatedAt: '2026-01-10T00:00:01.000Z',
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const task = await api.generationTasks.get('t1');

    expect(task).toEqual({
      id: 't1', type: 'batch-fission', status: 'queued', progress: 25,
      productId: '', videoId: '', createdAt: '2026-01-10T00:00:00.000Z', updatedAt: '2026-01-10T00:00:01.000Z',
      inputAssetId: undefined,
      outputAssetId: undefined,
      provider: undefined,
      model: undefined,
      promptVersion: undefined,
      providerResult: undefined,
      costAmount: undefined,
      costCurrency: undefined,
      errorCode: undefined,
      errorMessage: undefined,
      parameters: {},
    });
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/generation-tasks/t1', { credentials: 'include' });
  });

  it('posts cancel for a generation task', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { id: 't1', workspaceId: 'ws-1', type: 'batch-fission', status: 'cancelled', progress: 0, idempotencyKey: 'k1', productId: null, videoId: null, parameters: {}, createdAt: '2026-01-10T00:00:00.000Z', updatedAt: '2026-01-10T00:00:01.000Z' },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const task = await api.generationTasks.cancel('t1');

    expect(task.status).toBe('cancelled');
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/generation-tasks/t1/cancel', expect.objectContaining({ credentials: 'include', method: 'POST' }));
  });

  it('fetches generation versions and maps version, cost, and structured parameters', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: [{
        id: 'version-2',
        taskId: 't1',
        version: '2',
        provider: 'mock-openai',
        model: 'gpt-4o-mini-mock',
        promptVersion: 'storyboard-v2',
        inputAssetIds: ['asset-1'],
        outputAssetIds: [],
        parameters: {
          analysisEvidence: { frames: [{ assetId: 'frame-1', timestampSeconds: 1, url: '/api/v1/assets/frame-1/content' }] },
          aiStructuredOutput: {
            title: '测试分镜',
            shots: [{ index: 1, visual: '产品特写' }],
          },
        },
        cost: '0.018',
        createdBy: 'user-1',
        createdAt: '2026-01-10T00:00:02.000Z',
      }],
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const versions = await api.generationTasks.versions('t1');

    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      id: 'version-2',
      taskId: 't1',
      version: 2,
      cost: 0.018,
      inputAssetIds: ['asset-1'],
      outputAssetIds: [],
    });
    expect(versions[0].parameters.aiStructuredOutput).toEqual({
      title: '测试分镜',
      shots: [{ index: 1, visual: '产品特写' }],
    });
    expect(versions[0].parameters.analysisEvidence).toEqual({ frames: [{ assetId: 'frame-1', timestampSeconds: 1,
      url: 'https://api.longdao.test/api/v1/assets/frame-1/content' }] });
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/generation-tasks/t1/versions', { credentials: 'include' });
  });

  it('posts retry for a generation task', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { id: 't1', workspaceId: 'ws-1', type: 'batch-fission', status: 'queued', progress: 0, idempotencyKey: 'k1', productId: null, videoId: null, parameters: {}, createdAt: '2026-01-10T00:00:00.000Z', updatedAt: '2026-01-10T00:00:01.000Z' },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const task = await api.generationTasks.retry('t1');

    expect(task.status).toBe('queued');
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/generation-tasks/t1/retry', expect.objectContaining({ credentials: 'include', method: 'POST' }));
  });

  it('downloads analytics CSV export as raw text', async () => {
    const fetchMock = vi.fn().mockResolvedValue(textResponse('\uFEFF计划名称,状态\n合计,,'));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const csv = await api.analytics.export('7d');

    expect(csv).toBe('\uFEFF计划名称,状态\n合计,,');
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/analytics/export?period=7d', { credentials: 'include' });
  });

  it('maps 30d export period', async () => {
    const fetchMock = vi.fn().mockResolvedValue(textResponse('csv'));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await api.analytics.export('30d');

    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/analytics/export?period=30d', { credentials: 'include' });
  });

  it('returns empty string for empty export option', async () => {
    const fetchMock = vi.fn().mockResolvedValue(textResponse('csv'));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await expect(api.analytics.export('7d', { empty: true })).resolves.toBe('');
  });
});

describe('createServerApi prompts and ai cost', () => {
  it('lists prompt templates', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        items: [
          { id: 'p1', workspaceId: 'ws-1', name: 'A', kind: 'review', description: null, status: 'active', createdBy: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
        ],
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const items = await api.prompts.list({ kind: 'review', status: 'active' });

    expect(items).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/prompts?page=1&pageSize=20&kind=review&status=active', { credentials: 'include' });
  });

  it('creates prompt template', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { id: 'p2', workspaceId: 'ws-1', name: 'A', kind: 'product-video', description: null, status: 'active', createdBy: 'u1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    await api.prompts.create({ name: 'A', kind: 'product-video', systemPrompt: 'sys', userPrompt: 'user', variables: [] });

    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/prompts', expect.objectContaining({
      credentials: 'include',
      method: 'POST',
      body: JSON.stringify({ name: 'A', kind: 'product-video', systemPrompt: 'sys', userPrompt: 'user', variables: [] }),
    }));
  });

  it('fetches ai cost report', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        workspaceId: 'ws-1',
        generatedAt: '2026-01-01T00:00:00.000Z',
        summary: { totalTasks: 2, totalSucceeded: 2, totalFailed: 0, totalCostAmount: 1.5, currency: 'CNY' },
        items: [{ provider: 'openai', model: 'gpt-4o', promptVersion: null, tasks: 2, succeeded: 2, failed: 0, costAmount: 1.5, costCurrency: 'CNY' }],
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    const report = await api.analytics.aiCost();

    expect(report.summary.totalTasks).toBe(2);
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/v1/analytics/ai-cost', { credentials: 'include' });
  });


  it('loads current workspace brands from /api/v1/brands', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        items: [
          { id: 'brand-1', workspaceId: 'ws-1', name: '龙道示范品牌', metadata: { industry: '美妆' }, createdAt: '2026-01-01T00:00:00.000Z' },
        ],
        total: 1,
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const items = await api.brands.list();
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('龙道示范品牌');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/brands');
    expect(new Headers(init?.headers).get('x-workspace-id')).toBe('ws-1');
  });

  it('creates a brand via POST /api/v1/brands', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { id: 'brand-2', workspaceId: 'ws-1', name: '新品牌', metadata: { source: 'ui' }, createdAt: '2026-01-01T00:00:00.000Z' },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const brand = await api.brands.create({ name: ' 新品牌 ', metadata: { source: 'ui' } });
    expect(brand.name).toBe('新品牌');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/brands');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('x-workspace-id')).toBe('ws-1');
  });
});

describe('createServerApi asset lifecycle', () => {
  it('requests an upload url via POST /api/v1/assets/upload-url', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { uploadUrl: 'https://signed.test/put', expiresInSeconds: 3600, objectKey: 'assets/x.mp4', method: 'PUT' }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.assets.uploadUrl({ assetType: 'video', mimeType: 'video/mp4', objectKey: 'assets/x.mp4' });
    expect(result.uploadUrl).toBe('https://signed.test/put');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/assets/upload-url');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ assetType: 'video', mimeType: 'video/mp4', objectKey: 'assets/x.mp4' }));
    expect(new Headers(init?.headers).get('x-workspace-id')).toBe('ws-1');
  });

  it('updates an asset status via PATCH /api/v1/assets/:id/status', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { id: 'a1', assetType: 'video', mimeType: 'video/mp4', byteSize: 10, durationSeconds: 1, status: 'failed', sourceAssetId: 'v1' }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.assets.updateStatus('a1', { status: 'failed' });
    expect(result.status).toBe('failed');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/assets/a1/status');
    expect(init?.method).toBe('PATCH');
    expect(init?.body).toBe(JSON.stringify({ status: 'failed' }));
  });
});

describe('createServerApi campaign commands', () => {
  function serverCampaign(overrides = {}) {
    return {
      id: 'c1', workspaceId: 'ws-1', name: 'p1 · 智能投放', status: 'draft',
      dailyBudget: 12000, totalBudget: null, targetRoi: 2.5,
      startAt: '2026-09-20T00:00:00.000Z', endAt: '2026-09-27T23:59:59.000Z',
      spend: 0, gmv: 0, productId: 'p1', videoId: 'v1', adAccountId: 'a1',
      syncStatus: null, createdBy: 'u1', rejectReason: null, metadata: {},
      ...overrides,
    };
  }

  it('updates a campaign draft via PATCH /api/v1/campaigns/:id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: serverCampaign({ dailyBudget: 15000, targetRoi: 3 }), error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.campaigns.update('c1', {
      accountId: 'a1', productId: 'p1', videoId: 'v1', dailyBudget: 15000,
      start: '2026-09-20', end: '2026-09-27', targetRoi: 3,
      rules: { stopLoss: true, autoScale: false, stopLossThreshold: { spend: 300, roi: 1, durationHours: 24 }, autoScaleThreshold: { roiMultiplier: 1.2, maxBudgetIncreasePercent: 30 } },
    });
    expect(result.id).toBe('c1');
    expect(result.dailyBudget).toBe(15000);
    expect(result.targetRoi).toBe(3);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/campaigns/c1');
    expect(init?.method).toBe('PATCH');
    const body = JSON.parse(init?.body);
    expect(body.productId).toBe('p1');
    expect(body.videoId).toBe('v1');
    expect(body.dailyBudget).toBe(15000);
    expect(body.targetRoi).toBe(3);
    expect(body.adAccountId).toBe('a1');
    expect(body.rules).toMatchObject({ stopLoss: true, autoScale: false });
  });

  it('updates campaign rules via POST /api/v1/campaigns/:id/rules', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: serverCampaign(), error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.campaigns.updateRules('c1', { stopLoss: false, autoScale: true });
    expect(result.id).toBe('c1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/campaigns/c1/rules');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body)).toEqual({ rules: { stopLoss: false, autoScale: true } });
  });

  it('fetches adflow intelligence via GET /api/v1/adflow/intelligence', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        generatedAt: '2026-09-18T00:00:00.000Z', productTitle: '花知晓小雏菊腮红', videoTitle: null,
        suggestedDailyBudget: 12000, suggestedTargetRoi: 2.5,
        audience: { primaryAudience: '25-35岁 · 72% 女性', genderRatio: 72, coreInterests: ['美妆护肤'], activeHours: ['19:00-22:00'], basis: ['源视频转化率 8.9%'] },
        allocation: [{ label: '测评对比', percentage: 40, amount: 4800, color: '#fe2c55', reason: 'r' }],
        rationale: ['r1'],
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.campaigns.intelligence({ productId: 'p1', videoId: 'v1', budget: 12000 });
    expect(result.productTitle).toBe('花知晓小雏菊腮红');
    expect(result.suggestedDailyBudget).toBe(12000);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/adflow/intelligence?productId=p1&videoId=v1&budget=12000');
    expect(init?.method).toBeUndefined();
  });
});

describe('createServerApi workflow commands', () => {
  const workflow = {
    id: 'wf-1',
    workspaceId: 'ws-1',
    type: 'batch-fission',
    status: 'draft',
    currentStepId: 'st-1',
    productId: 'p1',
    videoId: 'v1',
    campaignId: null,
    createdBy: 'u1',
    createdAt: '2026-09-18T00:00:00.000Z',
    updatedAt: '2026-09-18T00:00:00.000Z',
    steps: [{
      id: 'st-1', workflowId: 'wf-1', stepOrder: 1, stepType: 'content_fission',
      status: 'pending', inputRefs: {}, outputRefs: {}, errorCode: null,
      errorMessage: null, startedAt: null, completedAt: null,
      createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z',
    }],
  };

  it('creates a workflow via POST /api/v1/workflows', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: workflow, error: null }, 201));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.workflows.create({
      type: 'batch-fission',
      productId: 'p1',
      videoId: 'v1',
      steps: [{ stepType: 'content_fission', inputRefs: { mode: 'test' } }],
    });
    expect(result).toMatchObject({ id: 'wf-1', type: 'batch-fission', status: 'draft' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/workflows');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body)).toEqual({
      type: 'batch-fission',
      productId: 'p1',
      videoId: 'v1',
      campaignId: undefined,
      steps: [{ stepType: 'content_fission', inputRefs: { mode: 'test' }, outputRefs: {} }],
    });
    expect(new Headers(init?.headers).get('x-workspace-id')).toBe('ws-1');
  });
});

describe('createServerApi review commands', () => {
  it.each([
    { pending: { video: '2', campaign: 1, generation: '3' }, total: '6' },
    { categories: [{ type: 'video', count: '2' }, { type: 'campaign', count: 1 }, { type: 'generation', count: '3' }], total: 6 },
    [{ type: 'video', count: '2' }, { type: 'campaign', count: 1 }, { type: 'generation', count: '3' }],
  ])('normalizes review summary counters from supported response formats (%j)', async (data) => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    expect(await api.reviews.summary()).toMatchObject({
      categories: [{ type: 'campaign', count: 1 }],
      total: 1,
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.longdao.test/api/v1/reviews/summary');
  });

  it('does not request the retired video approval queue', async () => {
    const fetchMock = vi.fn();
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    expect(await api.reviews.listVideos()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  function serverVideo(overrides = {}) {
    return {
      id: 'v1', workspaceId: 'ws-1', productId: 'p1', assetId: 'a1', title: '视频素材',
      creatorName: '达人', platform: '抖音', views: 1000000, conversionRate: 8.5,
      durationSeconds: 42, reviewStatus: 'approved', score: 96, copyrightStatus: 'safe',
      copyrightHint: null, metadata: {}, createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z', ...overrides,
    };
  }
  function serverCampaign(overrides = {}) {
    return {
      id: 'c1', workspaceId: 'ws-1', name: 'p1 · 智能投放', status: 'approved',
      dailyBudget: 12000, totalBudget: null, targetRoi: 2.5, startAt: null, endAt: null,
      spend: 0, gmv: 0, productId: 'p1', videoId: 'v1', adAccountId: 'a1',
      syncStatus: null, createdBy: 'u1', rejectReason: null, metadata: {},
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...overrides,
    };
  }

  it('approves a pending video via POST /api/v1/video-materials/:id/approve', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: serverVideo(), error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.reviews.approveVideo('v1');
    expect(result.reviewStatus).toBe('approved');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/video-materials/v1/approve');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{}');
  });

  it('rejects a pending video via POST /api/v1/video-materials/:id/reject', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: serverVideo({ reviewStatus: 'rejected' }), error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.reviews.rejectVideo('v1', '版权风险');
    expect(result.reviewStatus).toBe('rejected');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/video-materials/v1/reject');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body)).toEqual({ reason: '版权风险' });
  });

  it('approves a pending campaign via POST /api/v1/campaigns/:id/approve', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: serverCampaign(), error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.reviews.approveCampaign('c1');
    expect(result.status).toBe('approved');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/campaigns/c1/approve');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{}');
  });

  it('rejects a pending campaign via POST /api/v1/campaigns/:id/reject', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: serverCampaign({ status: 'rejected', rejectReason: 'ROI 不足' }), error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });
    const result = await api.reviews.rejectCampaign('c1', 'ROI 不足');
    expect(result.status).toBe('rejected');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.longdao.test/api/v1/campaigns/c1/reject');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body)).toEqual({ reason: 'ROI 不足' });
  });
});

describe('createServerApi product selection filter-options contract', () => {
  it('requests GET /api/v1/product-selection/filter-options with industry/categoryPath and maps value/label/count options', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: {
        industries: [{ value: '办公', label: '办公', count: 480 }],
        categories: [{ value: '办公设备', label: '办公设备', count: 240, parentId: '办公' }],
        subcategories: [{ value: '投影机类', label: '投影机类', count: 80, parentId: '办公设备' }],
        leafCategories: [{ value: '投影机', label: '投影机', count: 80, parentId: '投影机类' }],
        periods: [{ value: '近30天', label: '近30天', count: 480 }],
        leaderboards: [{ value: 'gmv', label: 'GMV 榜', count: 480 }],
        gmvRanges: [{ value: '0-50K', label: '0-50K', count: 120 }],
        source: 'server',
        syncedAt: '2026-09-20T00:00:00.000Z',
      },
      error: null,
    }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch, getWorkspaceId: () => 'ws-1' });

    const result = await api.productSelection.filterOptions({ industry: '办公', categoryPath: ['办公', '办公设备'] });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/v1/product-selection/filter-options');
    expect(url).toContain('industry=%E5%8A%9E%E5%85%AC');
    expect(url).toContain('categoryPath=%E5%8A%9E%E5%85%AC%2C%E5%8A%9E%E5%85%AC%E8%AE%BE%E5%A4%87');
    expect(init?.method ?? 'GET').toBe('GET');
    expect(result.industries).toEqual([{ id: '办公', name: '办公', level: 'industry', count: 480 }]);
    expect(result.categories[0]).toMatchObject({ id: '办公设备', name: '办公设备', level: 'category', parentId: '办公', count: 240 });
    expect(result.leafCategories[0]).toMatchObject({ id: '投影机', name: '投影机', level: 'leaf', count: 80 });
    expect(result.gmvRanges[0]).toMatchObject({ name: '0-50K', count: 120 });
  });
});


describe('bulk selected product video association', () => {
  const hash = 'doubao-baiying:earphones';
  const context = (overrides = {}) => ({ selectedId: hash, productId: 'platform-uuid', externalId: hash,
    title: '耳机', categoryPath: ['3C数码'], sourceProductId: '3787212783536439753', productUrl: null, allowTitleMatch: true, ...overrides });
  it('uses the API origin for metadata covers and prefers persisted posters over expired remote addresses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [
      { id: 'relative', sourceUrl: '/api/v1/video-materials/relative/media', previewUrl: '/api/v1/video-materials/relative/media', metadata: { sourceUrl: 'https://douyin.com/video/1', coverUrl: '/api/v1/video-materials/relative/cover' } },
      { id: 'persisted', metadata: { sourceUrl: 'https://douyin.com/video/2', coverAssetId: '11111111-1111-4111-8111-111111111111', coverUrl: 'https://expired.invalid/poster' } },
    ], includeLegacyCatalogue: false }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const result = await api.videos.list({ productIds: [] } as never);
    expect(result.find(item => item.id === 'relative')?.coverUrl).toBe('https://api.longdao.test/api/v1/video-materials/relative/cover');
    expect(result.find(item => item.id === 'relative')?.sourceUrl).toBe('https://api.longdao.test/api/v1/video-materials/relative/media');
    expect(result.find(item => item.id === 'relative')?.previewUrl).toBe('https://api.longdao.test/api/v1/video-materials/relative/media');
    expect(result.find(item => item.id === 'persisted')?.coverUrl).toBe('https://api.longdao.test/api/v1/video-materials/persisted/cover');
  });
  it('reports each server page before completing the list and keeps the same final sorting', async () => {
    const progress = vi.fn();
    const controller = new AbortController();
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      const page = Number(new URL(url).searchParams.get('page'));
      if (page === 2) expect(progress).toHaveBeenCalledTimes(1);
      return jsonResponse({ data: { items: [{ id: 'v' + page, views: page * 100, metadata: { sourceUrl: 'https://douyin.com/video/' + page } }], includeLegacyCatalogue: false, pageInfo: { hasNextPage: page === 1 } }, error: null });
    });
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const result = await api.videos.list({ productIds: [], sort: 'views', signal: controller.signal, onProgress: progress } as never);
    expect(progress.mock.calls.map(([items]) => items.map((item: { id: string }) => item.id))).toEqual([['v1'], ['v2', 'v1']]);
    expect(result.map(item => item.id)).toEqual(['v2', 'v1']);
    expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit).signal === controller.signal)).toBe(true);
  });
  it('does not continue fetching pages after the user changes filters', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: { items: [{ id: 'v1' }], pageInfo: { hasNextPage: true } }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(api.videos.list({ productIds: [], signal: controller.signal, onProgress: () => controller.abort() } as never)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('resolves imported selection identity before matching source materials and sends UUIDs to the server', async () => {
    const fetchMock = vi.fn(async (url: string) => jsonResponse({ data: url.endsWith('/selection-context') ? { products: [context()] } : { items: [] }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const items = await api.videos.list({ productIds: [hash] } as never);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.matchedProductIds?.includes(hash))).toBe(true);
    expect(items.every((item) => item.productId === 'buyin-product-3787212783536439753')).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.longdao.test/api/v1/video-materials/selection-context');
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get('productIds')).toBe('platform-uuid');
  });
  it('sends all 356 IDs in a POST body and bounds every video query to 100 UUIDs while fetching later pages', async () => {
    const contexts = Array.from({ length: 356 }, (_, index) => context({ selectedId: 'doubao-baiying:'+index, productId: 'uuid-'+index, externalId: 'doubao-baiying:'+index, sourceProductId: 'unrelated-'+index }));
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/selection-context')) return jsonResponse({ data: { products: contexts }, error: null });
      const params = new URL(url).searchParams;
      const firstGroup = params.get('productIds')?.split(',')[0] === 'uuid-0';
      const page = Number(params.get('page'));
      return jsonResponse({ data: {
        items: firstGroup ? [{ id: 'v'+page, productId: 'uuid-0', title: '真实原视频', metadata: { sourceUrl: 'https://www.douyin.com/video/'+page } }] : [],
        pageInfo: { hasNextPage: firstGroup && page === 1 },
      }, error: null });
    });
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const items = await api.videos.list({ productIds: contexts.map((product) => product.selectedId) } as never);
    expect(items.map((item) => item.id)).toEqual(['v1', 'v2']);
    expect(items[0].matchedProductIds).toEqual(['doubao-baiying:0']);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    expect(JSON.parse(calls[0][1].body as string).productIds).toHaveLength(356);
    for (const [url] of calls.slice(1)) expect(new URL(url).searchParams.get('productIds')?.split(',').length).toBeLessThanOrEqual(100);
  });
  it('labels unique same-title/category imports as candidates without inventing product IDs', async () => {
    const fetchMock = vi.fn(async (url: string) => jsonResponse({ data: url.endsWith('/selection-context') ? { products: [context({ sourceProductId: null, title: '记忆棉双人长枕头家用情侣1.5米一体长条枕夫妻亲子护颈1.8M深睡', categoryPath: ['家居日用'] })] } : { items: [] }, error: null }));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    const items = await api.videos.list({ productIds: [hash] } as never);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.matchBasis === 'exact_title_category')).toBe(true);
  });
  it('surfaces expired authentication instead of silently using imported candidate results', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: null, error: { code: 'UNAUTHORIZED', message: '请重新登录' } }, 401));
    const api = createServerApi({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(api.videos.list({ productIds: [hash] } as never)).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
