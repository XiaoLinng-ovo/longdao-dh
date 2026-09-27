import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { MockProductDataProvider } from '../apps/server/src/modules/product-selection/providers/mock-provider.ts';
import { JuliangBaiyingProductDataProvider, JuliangBaiyingProviderError } from '../apps/server/src/modules/product-selection/providers/juliang-baiying-provider.ts';

const workspaceId = 'provider-contract-test-workspace';
const provider = new MockProductDataProvider();

const searchInput = (overrides: Partial<Parameters<MockProductDataProvider['searchProducts']>[0]> = {}) => ({
  workspaceId,
  page: 1,
  pageSize: 20,
  ...overrides,
});


async function withHttpServer(
  handler: (request: http.IncomingMessage, response: http.ServerResponse) => void,
  run: (baseUrl: string) => Promise<void>,
) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('HTTP mock server has no address');
  try {
    await run(`http://127.0.0.1:${address.port}/api`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function withConfiguredJuliang(baseUrl: string, run: () => Promise<void>) {
  const keys = [
    'JULIANG_BAIYING_ENABLED',
    'JULIANG_BAIYING_BASE_URL',
    'JULIANG_BAIYING_ACCESS_TOKEN',
    'JULIANG_BAIYING_MAX_RETRIES',
    'JULIANG_BAIYING_RETRY_BASE_MS',
  ] as const;
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = baseUrl;
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'test-access-token';
    delete process.env.JULIANG_BAIYING_MAX_RETRIES;
    delete process.env.JULIANG_BAIYING_RETRY_BASE_MS;
    await run();
  } finally {
    for (const key of keys) {
      const value = original[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('选品 Provider 契约：行业筛选至少返回 20 条商品且不触发 fallback', async () => {
  const result = await provider.searchProducts(searchInput({ industry: '办公' }));

  assert.equal(result.source, 'mock');
  assert.equal(result.fallback, false);
  assert.ok(result.total >= 20);
  assert.equal(result.items.length, 20);
  assert.ok(result.items.every((item) => item.industry === '办公'));
});

test('选品 Provider 契约：一级类目筛选至少返回 20 条商品且类目路径正确', async () => {
  const result = await provider.searchProducts(searchInput({
    industry: '办公',
    categoryPath: ['办公', '办公设备'],
  }));

  assert.equal(result.fallback, false);
  assert.ok(result.total >= 20);
  assert.equal(result.items.length, 20);
  assert.ok(result.items.every((item) => item.categoryPath[0] === '办公' && item.categoryPath[1] === '办公设备'));
});

test('选品 Provider 契约：叶子类目筛选至少返回 20 条商品且类目路径正确', async () => {
  const result = await provider.searchProducts(searchInput({
    industry: '办公',
    categoryPath: ['办公', '办公设备', '投影机类', '投影机'],
  }));

  assert.equal(result.fallback, false);
  assert.ok(result.total >= 20);
  assert.equal(result.items.length, 20);
  assert.ok(result.items.every((item) => item.categoryPath[0] === '办公' && item.categoryPath[1] === '办公设备' && item.categoryPath[3] === '投影机'));
});

test('选品 Provider 契约：叶子类目四个 GMV 区间均至少有 20 条商品', async () => {
  const ranges = ['0-50K', '50-200K', '200-500K', '500K以上'];

  for (const gmvRange of ranges) {
    const result = await provider.searchProducts(searchInput({
      industry: '办公',
      categoryPath: ['办公', '办公设备', '投影机类', '投影机'],
      gmvRange,
    }));

    assert.equal(result.fallback, false, `${gmvRange} 不应触发 fallback`);
    assert.ok(result.total >= 20, `${gmvRange} 总数应至少为 20，实际为 ${result.total}`);
    assert.equal(result.items.length, 20, `${gmvRange} 首页应返回 20 条`);
    assert.ok(result.items.every((item) => item.industry === '办公'));
  }
});

test('选品 Provider 契约：无结果时 fallback=true，有精确结果时 fallback=false', async () => {
  const exact = await provider.searchProducts(searchInput({
    industry: '办公',
    categoryPath: ['办公', '办公设备', '投影机类', '投影机'],
    gmvRange: '0-50K',
  }));
  assert.equal(exact.fallback, false);
  assert.equal(exact.fallbackReason, undefined);

  const fallback = await provider.searchProducts(searchInput({
    industry: '办公',
    categoryPath: ['办公', '办公设备', '投影机类', '投影机'],
    gmvRange: '0-50K',
    keyword: '__provider_contract_no_such_product__',
  }));
  assert.equal(fallback.fallback, true);
  assert.ok(fallback.fallbackReason);
  assert.ok(fallback.items.length > 0);
  assert.ok(fallback.items.every((item) => item.categoryPath[0] === '办公' && item.categoryPath[1] === '办公设备' && item.categoryPath[3] === '投影机'));
});

test('选品 Provider 契约：类目接口和筛选项接口均非空', async () => {
  const allCategories = await provider.getCategories({ workspaceId });
  assert.ok(allCategories.length > 0);
  assert.ok(allCategories.some((category) => category.name === '办公'));
  assert.ok(allCategories.every((category) => category.children && category.children.length > 0));

  const scopedCategories = await provider.getCategories({ workspaceId, industry: '办公' });
  assert.equal(scopedCategories.length, 1);
  assert.equal(scopedCategories[0]?.name, '办公');

  const categories = await provider.getCategories({ workspaceId, parentId: scopedCategories[0]!.id });
  assert.ok(categories.length > 0);
  assert.ok(categories.every((category) => category.level === 'category' && category.productCount >= 20));

  const subcategories = await provider.getCategories({ workspaceId, parentId: categories[0]!.id });
  assert.ok(subcategories.length > 0);
  assert.ok(subcategories.every((category) => category.level === 'subcategory' && category.productCount >= 20));

  const options = await provider.getFilterOptions({
    workspaceId,
    industry: '办公',
    categoryPath: ['办公', '办公设备', '投影机类', '投影机'],
  });
  assert.ok(options.industries.length > 0);
  assert.ok(options.subcategories.length > 0);
  assert.ok(options.leafCategories.length > 0);
  assert.ok(options.periods.length > 0);
  assert.ok(options.leaderboards.length > 0);
  assert.ok(options.gmvRanges.length > 0);
  assert.ok(options.gmvRanges.filter((option) => option.value !== '全部GMV').every((option) => option.count >= 20));
});

test('选品 Provider 类目链路：初始和逐级筛选都保留完整的四级类目选项', async () => {
  const allCategories = await provider.getCategories({ workspaceId });
  const flatten = (nodes: typeof allCategories): typeof allCategories => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
  const levels = new Set(flatten(allCategories).map((node) => node.level));
  assert.deepEqual([...levels].sort(), ['category', 'industry', 'leaf', 'subcategory']);

  const initial = await provider.getFilterOptions({ workspaceId });
  assert.ok(initial.industries.length > 0);
  assert.ok(initial.categories.length > 0);
  assert.ok(initial.subcategories.length > 0);
  assert.ok(initial.leafCategories.length > 0);

  const byCategory = await provider.getFilterOptions({
    workspaceId,
    industry: '办公',
    categoryPath: ['办公', '办公设备'],
  });
  assert.ok(byCategory.industries.some((option) => option.value === '办公'));
  assert.ok(byCategory.categories.some((option) => option.value === '办公设备'));
  assert.ok(byCategory.subcategories.length > 0);
  assert.ok(byCategory.leafCategories.length > 0);
  assert.ok(byCategory.leafCategories.every((option) => ['投影机', '打印机', '收银机', '安防监控'].includes(option.value)));

  const bySubcategory = await provider.getFilterOptions({
    workspaceId,
    categoryPath: ['办公', '办公设备', '投影机类'],
  });
  assert.ok(bySubcategory.categories.length > 0);
  assert.ok(bySubcategory.subcategories.some((option) => option.value === '投影机类'));
  assert.ok(bySubcategory.leafCategories.some((option) => option.value === '投影机'));

  // 兼容历史三段路径：传入叶子名称时也不能把父级或叶子选项清空。
  const byLegacyLeaf = await provider.getFilterOptions({
    workspaceId,
    categoryPath: ['办公', '办公设备', '投影机'],
  });
  assert.ok(byLegacyLeaf.industries.length > 0);
  assert.ok(byLegacyLeaf.categories.length > 0);
  assert.ok(byLegacyLeaf.subcategories.some((option) => option.value === '投影机类'));
  assert.ok(byLegacyLeaf.leafCategories.some((option) => option.value === '投影机'));
});

test('选品 Provider 类目链路：按父级读取子树时每一级数量与层级正确', async () => {
  const industries = await provider.getCategories({ workspaceId });
  const office = industries.find((category) => category.name === '办公');
  assert.ok(office);
  const categories = await provider.getCategories({ workspaceId, parentId: office.id });
  assert.ok(categories.length > 0);
  assert.ok(categories.every((category) => category.level === 'category'));
  const devices = categories.find((category) => category.name === '办公设备');
  assert.ok(devices);
  const subcategories = await provider.getCategories({ workspaceId, parentId: devices.id });
  assert.ok(subcategories.length > 0);
  assert.ok(subcategories.every((category) => category.level === 'subcategory'));
  const projectorGroup = subcategories.find((category) => category.name === '投影机类');
  assert.ok(projectorGroup);
  const leaves = await provider.getCategories({ workspaceId, parentId: projectorGroup.id });
  assert.ok(leaves.length > 0);
  assert.ok(leaves.every((category) => category.level === 'leaf'));
});

test('巨量百应 Provider 契约：未配置时返回 not_configured 状态并拒绝搜索', async () => {
  const envKeys = [
    'JULIANG_BAIYING_ENABLED',
    'JULIANG_BAIYING_BASE_URL',
    'JULIANG_BAIYING_APP_KEY',
    'JULIANG_BAIYING_APP_SECRET',
    'JULIANG_BAIYING_ACCESS_TOKEN',
  ] as const;
  const original = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

  try {
    for (const key of envKeys) delete process.env[key];

    const juliangProvider = new JuliangBaiyingProductDataProvider();
    const status = juliangProvider.getSyncStatus();
    assert.equal(status.provider, 'juliang_baiying');
    assert.equal(status.configured, false);
    assert.equal(status.status, 'not_configured');
    assert.equal(status.itemCount, 0);
    assert.equal(status.categoryCount, 0);
    assert.match(status.message, /尚未配置/);

    const sync = await juliangProvider.syncProducts({ workspaceId });
    assert.equal(sync.status, 'not_configured');
    assert.equal(sync.itemCount, 0);
    assert.equal(sync.categoryCount, 0);
    assert.equal(sync.syncedAt, null);
    assert.match(sync.message, /尚未配置/);

    await assert.rejects(
      () => juliangProvider.searchProducts(searchInput()),
      /尚未配置/,
    );
  } finally {
    for (const key of envKeys) {
      const value = original[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('巨量百应 Provider 契约：配置后按统一上游 envelope 映射类目、筛选项和分页商品', async () => {
  const envKeys = [
    'JULIANG_BAIYING_ENABLED',
    'JULIANG_BAIYING_BASE_URL',
    'JULIANG_BAIYING_ACCESS_TOKEN',
    'JULIANG_BAIYING_CATEGORIES_PATH',
    'JULIANG_BAIYING_FILTER_OPTIONS_PATH',
    'JULIANG_BAIYING_PRODUCTS_PATH',
  ] as const;
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; init?: RequestInit }> = [];

  try {
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = 'https://baiying.example.test/api';
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'test-access-token';
    process.env.JULIANG_BAIYING_CATEGORIES_PATH = '/catalog/categories';
    process.env.JULIANG_BAIYING_FILTER_OPTIONS_PATH = '/catalog/filter-options';
    process.env.JULIANG_BAIYING_PRODUCTS_PATH = '/catalog/products';

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.includes('/catalog/categories')) {
        return new Response(JSON.stringify({ data: { items: [{ id: 'industry-office', name: '办公', level: 'industry', productCount: 20, children: [{ id: 'category-device', name: '办公设备', level: 'category', productCount: 20 }] }] }, error: null, requestId: 'req-category' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/catalog/filter-options')) {
        return new Response(JSON.stringify({ data: { industries: [{ value: '办公', label: '办公', count: 20 }], categories: [{ value: '办公设备', label: '办公设备', count: 20, parentId: '办公' }], periods: [{ value: '30d', label: '近30天', count: 20 }], leaderboards: [{ value: 'gmv', label: 'GMV榜', count: 20 }], gmvRanges: [{ value: '0-50K', label: '0-50K', count: 20 }] }, error: null }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ data: { items: [{ id: 'p-1', title: '办公投影机', categoryPath: ['办公', '办公设备', '投影机类', '投影机'], categoryIds: ['industry-office', 'category-device', 'leaf-projector'], price: '99.9', gmv: '120000', sales: '30', imageUrl: 'https://img.example.test/p-1.png' }], total: 41, page: 2, pageSize: 20, pageInfo: { totalPages: 3, hasNextPage: true, hasPreviousPage: true }, syncedAt: '2026-09-18T00:00:00.000Z' }, error: null, requestId: 'req-products' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    const juliangProvider = new JuliangBaiyingProductDataProvider();
    const categories = await juliangProvider.getCategories({ workspaceId, industry: '办公' });
    assert.equal(categories[0]?.name, '办公');
    assert.equal(categories[0]?.children?.[0]?.level, 'category');

    const options = await juliangProvider.getFilterOptions({ workspaceId, industry: '办公', categoryPath: ['办公', '办公设备'] });
    assert.equal(options.industries[0]?.value, '办公');
    assert.equal(options.gmvRanges[0]?.count, 20);

    const result = await juliangProvider.searchProducts({ workspaceId, page: 2, pageSize: 20, industry: '办公', categoryPath: ['办公', '办公设备'], keyword: '投影', leaderboard: 'gmv', period: '30d', gmvRange: '0-50K', source: 'juliang_baiying' });
    assert.equal(result.page, 2);
    assert.equal(result.pageSize, 20);
    assert.equal(result.total, 41);
    assert.equal(result.items[0]?.title, '办公投影机');
    assert.equal(result.items[0]?.source, 'juliang_baiying');

    const productsRequest = requests.find((request) => request.url.includes('/catalog/products'));
    assert.ok(productsRequest);
    assert.match(productsRequest.url, /page=2/);
    assert.match(productsRequest.url, /pageSize=20/);
    assert.match(productsRequest.url, /leaderboard=gmv/);
    assert.match(productsRequest.url, /period=30d/);
    assert.match(productsRequest.url, /categoryPath=%E5%8A%9E%E5%85%AC%2C%E5%8A%9E%E5%85%AC%E8%AE%BE%E5%A4%87/);
    assert.equal(new Headers(productsRequest.init?.headers).get('authorization'), 'Bearer test-access-token');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of envKeys) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('巨量百应 Provider 契约：错误 envelope 保留 HTTP 状态和上游错误消息', async () => {
  const envKeys = ['JULIANG_BAIYING_ENABLED', 'JULIANG_BAIYING_BASE_URL', 'JULIANG_BAIYING_ACCESS_TOKEN'] as const;
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  try {
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = 'https://baiying.example.test/api';
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'test-access-token';
    globalThis.fetch = (async () => new Response(JSON.stringify({ data: null, error: { code: 'TOKEN_EXPIRED', message: 'access token expired' } }), { status: 401 })) as typeof fetch;
    const juliangProvider = new JuliangBaiyingProductDataProvider();
    await assert.rejects(() => juliangProvider.searchProducts(searchInput()), /HTTP 401.*access token expired/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of envKeys) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});








test('巨量百应 Provider 契约：429 有限次指数退避重试后成功并带回 request id', async () => {
  let attempts = 0;
  await withHttpServer((_request, response) => {
    attempts += 1;
    if (attempts < 3) {
      response.writeHead(429, { 'content-type': 'application/json', 'x-request-id': `req-429-${attempts}` });
      response.end(JSON.stringify({ error: { message: 'rate limited' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'req-success' });
    response.end(JSON.stringify({ data: { items: [], total: 0, page: 1, pageSize: 20 }, error: null }));
  }, async (baseUrl) => {
    await withConfiguredJuliang(baseUrl, async () => {
      const sleeps: number[] = [];
      const juliangProvider = new JuliangBaiyingProductDataProvider({
        sleep: async (milliseconds) => { sleeps.push(milliseconds); },
        random: () => 0,
        maxRetries: 2,
        retryBaseMs: 10,
      });
      const result = await juliangProvider.searchProducts(searchInput());
      assert.equal(attempts, 3);
      assert.deepEqual(sleeps, [10, 20]);
      assert.equal((result as { requestId?: string }).requestId, 'req-success');
    });
  });
});

test('巨量百应 Provider 契约：5xx 耗尽重试后抛 PLATFORM_UNAVAILABLE 并保留 request id', async () => {
  let attempts = 0;
  await withHttpServer((_request, response) => {
    attempts += 1;
    response.writeHead(503, { 'content-type': 'application/json', 'x-request-id': 'req-503' });
    response.end(JSON.stringify({ error: { code: 'SERVICE_BUSY', message: 'upstream busy' } }));
  }, async (baseUrl) => {
    await withConfiguredJuliang(baseUrl, async () => {
      const sleeps: number[] = [];
      const juliangProvider = new JuliangBaiyingProductDataProvider({
        sleep: async (milliseconds) => { sleeps.push(milliseconds); },
        random: () => 0,
        maxRetries: 1,
        retryBaseMs: 5,
      });
      await assert.rejects(
        () => juliangProvider.searchProducts(searchInput()),
        (error: unknown) => {
          assert.ok(error instanceof JuliangBaiyingProviderError);
          assert.equal(error.code, 'PLATFORM_UNAVAILABLE');
          assert.equal(error.requestId, 'req-503');
          assert.match(error.message, /HTTP 503.*upstream busy/);
          return true;
        },
      );
      assert.equal(attempts, 2);
      assert.deepEqual(sleeps, [5]);
    });
  });
});

test('巨量百应 Provider 契约：401 映射 PLATFORM_UNAUTHORIZED 并保留 request id', async () => {
  await withHttpServer((_request, response) => {
    response.writeHead(401, { 'content-type': 'application/json', 'x-request-id': 'req-401' });
    response.end(JSON.stringify({ error: { code: 'TOKEN_EXPIRED', message: 'access token expired' } }));
  }, async (baseUrl) => {
    await withConfiguredJuliang(baseUrl, async () => {
      const juliangProvider = new JuliangBaiyingProductDataProvider({ maxRetries: 0 });
      await assert.rejects(
        () => juliangProvider.searchProducts(searchInput()),
        (error: unknown) => {
          assert.ok(error instanceof JuliangBaiyingProviderError);
          assert.equal(error.code, 'PLATFORM_UNAUTHORIZED');
          assert.equal(error.requestId, 'req-401');
          assert.match(error.message, /HTTP 401.*access token expired/);
          return true;
        },
      );
    });
  });
});

test('选品数据源解析：未显式指定时默认使用豆包联网采集', async () => {
  const { defaultProductSelectionSource, productSelectionSource, getProductSelectionProvider, isJuliangBaiyingConfigured } = await import('../apps/server/src/modules/product-selection/service.ts');
  const keys = ['PRODUCT_SELECTION_DEFAULT_SOURCE', 'NODE_ENV', 'JULIANG_BAIYING_ENABLED', 'JULIANG_BAIYING_BASE_URL', 'JULIANG_BAIYING_ACCESS_TOKEN'] as const;
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    delete process.env.PRODUCT_SELECTION_DEFAULT_SOURCE;
    delete process.env.NODE_ENV;
    delete process.env.JULIANG_BAIYING_ENABLED;
    delete process.env.JULIANG_BAIYING_BASE_URL;
    delete process.env.JULIANG_BAIYING_ACCESS_TOKEN;
    assert.equal(isJuliangBaiyingConfigured(), false);
    assert.equal(defaultProductSelectionSource(), 'doubao_search');
    assert.equal(getProductSelectionProvider().name, 'doubao_search');
    assert.equal(productSelectionSource(undefined), 'doubao_search');
    assert.equal(productSelectionSource('juliang_baiying'), 'juliang_baiying');
    assert.equal(productSelectionSource('mock'), 'mock');
    assert.equal(productSelectionSource('not-a-source'), undefined);

    process.env.NODE_ENV = 'production';
    assert.equal(defaultProductSelectionSource(), 'doubao_search');

    process.env.PRODUCT_SELECTION_DEFAULT_SOURCE = 'mock';
    assert.equal(defaultProductSelectionSource(), 'mock');
    assert.equal(getProductSelectionProvider().name, 'mock');

    process.env.PRODUCT_SELECTION_DEFAULT_SOURCE = 'juliang_baiying';
    assert.equal(defaultProductSelectionSource(), 'juliang_baiying');

    delete process.env.PRODUCT_SELECTION_DEFAULT_SOURCE;
    process.env.NODE_ENV = 'development';
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = 'https://example.test';
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'token';
    assert.equal(isJuliangBaiyingConfigured(), true);
    assert.equal(defaultProductSelectionSource(), 'doubao_search');
  } finally {
    for (const key of keys) {
      const value = original[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('巨量百应 Provider 解析：支持多层 data/result/payload envelope、别名数组和嵌套 request id', async () => {
  const envKeys = [
    'JULIANG_BAIYING_ENABLED',
    'JULIANG_BAIYING_BASE_URL',
    'JULIANG_BAIYING_ACCESS_TOKEN',
    'JULIANG_BAIYING_CATEGORIES_PATH',
    'JULIANG_BAIYING_FILTER_OPTIONS_PATH',
    'JULIANG_BAIYING_PRODUCTS_PATH',
  ] as const;
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  try {
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = 'https://baiying.example.test/api';
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'test-access-token';
    process.env.JULIANG_BAIYING_CATEGORIES_PATH = '/nested/categories';
    process.env.JULIANG_BAIYING_FILTER_OPTIONS_PATH = '/nested/filter-options';
    process.env.JULIANG_BAIYING_PRODUCTS_PATH = '/nested/products';

    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.includes('/nested/categories')) {
        return new Response(JSON.stringify({ result: { request_id: 'nested-category', data: { categoryTree: [{ id: 'industry-office', name: '办公', level: 'industry', children: [{ id: 'category-device', name: '办公设备', level: 'category' }] }] } } }), { status: 200 });
      }
      if (url.includes('/nested/filter-options')) {
        return new Response(JSON.stringify({ payload: { requestId: 'nested-filter', data: { filterOptions: { industries: [{ value: '办公', label: '办公' }], subCategories: { items: [{ value: '办公设备', label: '办公设备' }] }, gmv_ranges: [{ value: '0-50K', label: '0-50K', count: 20 }] } } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { result: { request_id: 'nested-products', product_list: [{ itemId: 'p-1', productName: '办公投影机', category_path: ['办公', '办公设备'], price: '99.9' }], total_count: 1, current_page: 1, page_size: 20, pagination: { total_pages: 1, has_next_page: false } } } }), { status: 200 });
    }) as typeof fetch;

    const juliangProvider = new JuliangBaiyingProductDataProvider();
    const categories = await juliangProvider.getCategories({ workspaceId });
    assert.equal(categories[0]?.name, '办公');
    assert.equal(categories[0]?.children?.[0]?.name, '办公设备');
    assert.equal((categories as { requestId?: string }).requestId, 'nested-category');

    const options = await juliangProvider.getFilterOptions({ workspaceId });
    assert.equal(options.industries[0]?.value, '办公');
    assert.equal(options.subcategories[0]?.value, '办公设备');
    assert.equal(options.gmvRanges[0]?.value, '0-50K');
    assert.equal((options as { requestId?: string }).requestId, 'nested-filter');

    const result = await juliangProvider.searchProducts(searchInput());
    assert.equal(result.items[0]?.id, 'p-1');
    assert.equal(result.items[0]?.title, '办公投影机');
    assert.equal(result.total, 1);
    assert.equal(result.pageInfo.totalPages, 1);
    assert.equal((result as { requestId?: string }).requestId, 'nested-products');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of envKeys) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('巨量百应 Provider 类目链路：filter-options 仅返回 categoryTree 时仍展开四级选项', async () => {
  const envKeys = ['JULIANG_BAIYING_ENABLED', 'JULIANG_BAIYING_BASE_URL', 'JULIANG_BAIYING_ACCESS_TOKEN', 'JULIANG_BAIYING_FILTER_OPTIONS_PATH'] as const;
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  try {
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = 'https://baiying.example.test/api';
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'test-access-token';
    process.env.JULIANG_BAIYING_FILTER_OPTIONS_PATH = '/tree/filter-options';
    globalThis.fetch = (async () => new Response(JSON.stringify({ data: {
      categoryTree: [{ id: 'industry-office', name: '办公', children: [{ id: 'category-device', name: '办公设备', children: [{ id: 'subcategory-projector', name: '投影机类', children: [{ id: 'leaf-projector', name: '投影机', count: 20 }] }] }] }],
      periods: [{ value: '30d', label: '近30天', count: 20 }],
    } }), { status: 200 })) as typeof fetch;

    const juliangProvider = new JuliangBaiyingProductDataProvider();
    const options = await juliangProvider.getFilterOptions({ workspaceId });
    assert.deepEqual(options.industries.map((option) => option.value), ['industry-office']);
    assert.deepEqual(options.categories.map((option) => option.value), ['category-device']);
    assert.deepEqual(options.subcategories.map((option) => option.value), ['subcategory-projector']);
    assert.deepEqual(options.leafCategories.map((option) => option.value), ['leaf-projector']);
    assert.equal(options.leafCategories[0]?.parentId, 'subcategory-projector');
    assert.equal(options.periods[0]?.value, '30d');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of envKeys) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('巨量百应 Provider 类目链路：扁平 parentId 类目也会重建为四级树', async () => {
  const envKeys = ['JULIANG_BAIYING_ENABLED', 'JULIANG_BAIYING_BASE_URL', 'JULIANG_BAIYING_ACCESS_TOKEN'] as const;
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  try {
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = 'https://baiying.example.test/api';
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'test-access-token';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/categories')) {
        return new Response(JSON.stringify({ data: { items: [
          { id: 'industry-office', name: '办公', level: 'industry', parentId: null },
          { id: 'category-device', name: '办公设备', level: 'category', parentId: 'industry-office' },
          { id: 'subcategory-projector', name: '投影机类', level: 'subcategory', parentId: 'category-device' },
          { id: 'leaf-projector', name: '投影机', level: 'leaf', parentId: 'subcategory-projector', count: 20 },
        ] } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const juliangProvider = new JuliangBaiyingProductDataProvider();
    const categories = await juliangProvider.getCategories({ workspaceId });
    assert.equal(categories.length, 1);
    assert.equal(categories[0]?.level, 'industry');
    assert.equal(categories[0]?.children?.[0]?.level, 'category');
    assert.equal(categories[0]?.children?.[0]?.children?.[0]?.level, 'subcategory');
    assert.equal(categories[0]?.children?.[0]?.children?.[0]?.children?.[0]?.level, 'leaf');
    assert.equal(categories[0]?.children?.[0]?.children?.[0]?.children?.[0]?.parentId, 'subcategory-projector');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of envKeys) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('巨量百应 Provider 类目链路：筛选项别名为单数时仍返回完整四级选项', async () => {
  const envKeys = ['JULIANG_BAIYING_ENABLED', 'JULIANG_BAIYING_BASE_URL', 'JULIANG_BAIYING_ACCESS_TOKEN'] as const;
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  try {
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = 'https://baiying.example.test/api';
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'test-access-token';
    globalThis.fetch = (async () => new Response(JSON.stringify({ data: {
      subcategory: [{ value: 'subcategory-projector', label: '投影机类', parentId: 'category-device', count: 20 }],
      leaf: [{ value: 'leaf-projector', label: '投影机', parentId: 'subcategory-projector', count: 20 }],
      category: [{ value: 'category-device', label: '办公设备', parentId: 'industry-office', count: 80 }],
      industry: [{ value: 'industry-office', label: '办公', parentId: null, count: 80 }],
    } }), { status: 200 })) as typeof fetch;

    const juliangProvider = new JuliangBaiyingProductDataProvider();
    const options = await juliangProvider.getFilterOptions({ workspaceId });
    assert.deepEqual(options.industries.map((option) => option.value), ['industry-office']);
    assert.deepEqual(options.categories.map((option) => option.value), ['category-device']);
    assert.deepEqual(options.subcategories.map((option) => option.value), ['subcategory-projector']);
    assert.deepEqual(options.leafCategories.map((option) => option.value), ['leaf-projector']);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of envKeys) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('巨量百应 Provider 解析：HTTP 200 的 success=false/code 非零也会转成明确业务错误', async () => {
  const envKeys = ['JULIANG_BAIYING_ENABLED', 'JULIANG_BAIYING_BASE_URL', 'JULIANG_BAIYING_ACCESS_TOKEN'] as const;
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  try {
    process.env.JULIANG_BAIYING_ENABLED = 'true';
    process.env.JULIANG_BAIYING_BASE_URL = 'https://baiying.example.test/api';
    process.env.JULIANG_BAIYING_ACCESS_TOKEN = 'test-access-token';
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ result: { success: false, code: 1001, msg: 'invalid app credential', requestId: 'req-business-error' } }), { status: 200 });
    }) as typeof fetch;

    const juliangProvider = new JuliangBaiyingProductDataProvider({ maxRetries: 0 });
    await assert.rejects(
      () => juliangProvider.searchProducts(searchInput()),
      (error: unknown) => {
        assert.ok(error instanceof JuliangBaiyingProviderError);
        assert.equal(error.code, 'PLATFORM_REQUEST_FAILED');
        assert.equal(error.status, 200);
        assert.equal(error.requestId, 'req-business-error');
        assert.match(error.message, /invalid app credential/);
        return true;
      },
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of envKeys) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
