import type {
  ProductDataProvider,
  ProductSelectionCategory,
  ProductSelectionCategoryLevel,
  ProductSelectionFilterOption,
  ProductSelectionFilterOptions,
  ProductSelectionFilters,
  ProductSelectionProduct,
  ProductSelectionSearchResult,
  ProductSelectionSyncResult,
  ProductSelectionSyncStatus,
} from '../types.js';

const now = () => new Date().toISOString();
type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asObject = (value: unknown): JsonObject => isObject(value) ? value : {};
const asString = (value: unknown, fallback = '') => value === undefined || value === null ? fallback : String(value);
const asNumber = (value: unknown, fallback = 0) => { const parsed = typeof value === 'number' ? value : Number(value); return Number.isFinite(parsed) ? parsed : fallback; };
const payloadOf = (value: unknown): unknown => isObject(value) && value.data !== undefined && value.data !== null ? value.data : value;
const arrayFrom = (value: unknown, keys: string[]): unknown[] => {
  if (Array.isArray(value)) return value;
  const object = asObject(value);
  for (const key of keys) if (Array.isArray(object[key])) return object[key] as unknown[];
  return [];
};
const queryPath = (path: string, params: Record<string, string | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const serialized = query.toString();
  return serialized ? `${path}?${serialized}` : path;
};

export type JuliangBaiyingErrorCode =
  | 'NOT_CONFIGURED'
  | 'PLATFORM_UNAUTHORIZED'
  | 'PLATFORM_NOT_FOUND'
  | 'PLATFORM_RATE_LIMITED'
  | 'PLATFORM_UNAVAILABLE'
  | 'PLATFORM_INVALID_RESPONSE'
  | 'PLATFORM_REQUEST_FAILED';

export class JuliangBaiyingProviderError extends Error {
  readonly code: JuliangBaiyingErrorCode;
  readonly status?: number;
  readonly requestId?: string;

  constructor(
    code: JuliangBaiyingErrorCode,
    message: string,
    options: { status?: number; requestId?: string } = {},
  ) {
    super(message);
    this.name = 'JuliangBaiyingProviderError';
    this.code = code;
    this.status = options.status;
    this.requestId = options.requestId;
  }
}

export type JuliangBaiyingProviderDependencies = {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  maxRetries?: number;
  retryBaseMs?: number;
};

function readInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

function platformErrorCode(status: number): JuliangBaiyingErrorCode {
  if (status === 401 || status === 403) return 'PLATFORM_UNAUTHORIZED';
  if (status === 404) return 'PLATFORM_NOT_FOUND';
  if (status === 429) return 'PLATFORM_RATE_LIMITED';
  if (status >= 500) return 'PLATFORM_UNAVAILABLE';
  return 'PLATFORM_REQUEST_FAILED';
}

function requestIdFrom(response: Response, payload: unknown): string | undefined {
  const headerNames = ['x-request-id', 'x-requestid', 'request-id', 'x-tt-logid', 'x-log-id'];
  for (const name of headerNames) {
    const value = response.headers.get(name)?.trim();
    if (value) return value;
  }
  const object = asObject(payload);
  const nested = asObject(object.data);
  const value = object.requestId ?? object.request_id ?? object.traceId ?? object.trace_id ?? object.logId
    ?? nested.requestId ?? nested.request_id ?? nested.traceId ?? nested.trace_id;
  return value === undefined || value === null ? undefined : String(value);
}

/**
 * 巨量百应适配器边界：凭据配置后才允许发起真实请求。
 * 上游路径和字段转换集中在此处，业务路由只依赖内部 ProductDataProvider 契约。
 * 当前仅启用 access token 请求模式；APP_KEY/APP_SECRET 仅作为未来官方签名接入的配置预留。
 */
export class JuliangBaiyingProductDataProvider implements ProductDataProvider {
  readonly name = 'juliang_baiying' as const;
  private readonly notConfiguredMessage = '巨量百应数据源尚未配置，请先配置开放平台凭据';
  private readonly dependencies: JuliangBaiyingProviderDependencies;
  private lastRequestId?: string;

  constructor(dependencies: JuliangBaiyingProviderDependencies = {}) {
    this.dependencies = dependencies;
  }

  private get configured() {
    return process.env.JULIANG_BAIYING_ENABLED?.trim().toLowerCase() === 'true'
      && Boolean(process.env.JULIANG_BAIYING_BASE_URL?.trim())
      && Boolean(process.env.JULIANG_BAIYING_ACCESS_TOKEN?.trim());
  }

  private get maxRetries() {
    return this.dependencies.maxRetries ?? readInteger(process.env.JULIANG_BAIYING_MAX_RETRIES, 2, 0, 5);
  }

  private get retryBaseMs() {
    return this.dependencies.retryBaseMs ?? readInteger(process.env.JULIANG_BAIYING_RETRY_BASE_MS, 250, 0, 30_000);
  }

  private endpoint(name: 'categories' | 'filterOptions' | 'products' | 'sync') {
    const configuredPath = { categories: process.env.JULIANG_BAIYING_CATEGORIES_PATH, filterOptions: process.env.JULIANG_BAIYING_FILTER_OPTIONS_PATH, products: process.env.JULIANG_BAIYING_PRODUCTS_PATH, sync: process.env.JULIANG_BAIYING_SYNC_PATH }[name];
    return configuredPath || { categories: '/categories', filterOptions: '/filter-options', products: '/products', sync: '/products/sync' }[name];
  }

  getLastRequestId(): string | undefined {
    return this.lastRequestId;
  }

  async getCategories(input: { workspaceId: string; parentId?: string; industry?: string }): Promise<ProductSelectionCategory[]> {
    this.ensureConfigured();
    const { data: raw, requestId } = await this.fetchJson(queryPath(this.endpoint('categories'), { industry: input.industry, parentId: input.parentId }));
    const payload = payloadOf(raw);
    const object = asObject(payload);
    const nested = asObject(object.categories);
    const directItems = arrayFrom(payload, ['items', 'categories', 'categoryTree', 'list']);
    const items = directItems.length ? directItems : arrayFrom(nested, ['items', 'categories', 'list']);
    const result = items.map((item, index) => this.mapCategory(item, null, index));
    return Object.assign(result, requestId ? { requestId } : {});
  }

  async getFilterOptions(input: { workspaceId: string; industry?: string; categoryPath?: string[] }): Promise<ProductSelectionFilterOptions> {
    this.ensureConfigured();
    const { data: raw, requestId } = await this.fetchJson(queryPath(this.endpoint('filterOptions'), { industry: input.industry, categoryPath: input.categoryPath?.length ? input.categoryPath.join(',') : undefined }));
    const payload = payloadOf(raw);
    const object = asObject(payload);
    const optionPayload = asObject(object.filterOptions ?? object.options ?? payload);
    const optionList = (key: string, level?: ProductSelectionCategoryLevel): ProductSelectionFilterOption[] => arrayFrom(optionPayload[key], ['items', 'options', 'list']).map((item, index) => this.mapFilterOption(item, level, index));
    const result: ProductSelectionFilterOptions & { requestId?: string } = {
      industries: optionList('industries', 'industry'),
      categories: optionList('categories', 'category'),
      subcategories: optionList('subcategories', 'subcategory'),
      leafCategories: optionList('leafCategories', 'leaf'),
      periods: optionList('periods'),
      leaderboards: optionList('leaderboards'),
      gmvRanges: optionList('gmvRanges'),
      source: this.name,
      syncedAt: typeof optionPayload.syncedAt === 'string' ? optionPayload.syncedAt : now(),
    };
    if (requestId) result.requestId = requestId;
    return result;
  }

  async searchProducts(input: ProductSelectionFilters): Promise<ProductSelectionSearchResult> {
    this.ensureConfigured();
    const { data: raw, requestId } = await this.fetchJson(queryPath(this.endpoint('products'), { page: String(input.page), pageSize: String(input.pageSize), industry: input.industry, keyword: input.keyword, leaderboard: input.leaderboard, period: input.period, gmvRange: input.gmvRange, categoryPath: input.categoryPath?.length ? input.categoryPath.join(',') : undefined }));
    const payload = payloadOf(raw);
    const object = asObject(payload);
    const items = arrayFrom(payload, ['items', 'products', 'list']);
    const upstreamPageInfo = asObject(object.pageInfo);
    const page = asNumber(object.page ?? upstreamPageInfo.page, input.page);
    const pageSize = asNumber(object.pageSize ?? upstreamPageInfo.pageSize, input.pageSize);
    const total = asNumber(object.total ?? upstreamPageInfo.total, items.length);
    const totalPages = asNumber(object.totalPages ?? upstreamPageInfo.totalPages, total === 0 ? 0 : Math.ceil(total / pageSize));
    const result: ProductSelectionSearchResult & { requestId?: string } = {
      items: items.map((item, index) => this.mapProduct(asObject(item), input.workspaceId, index)),
      total,
      page,
      pageSize,
      source: this.name,
      fallback: object.fallback === true,
      ...(typeof object.fallbackReason === 'string' ? { fallbackReason: object.fallbackReason } : {}),
      syncedAt: typeof object.syncedAt === 'string' ? object.syncedAt : now(),
      pageInfo: { page, pageSize, totalPages, hasNextPage: typeof upstreamPageInfo.hasNextPage === 'boolean' ? upstreamPageInfo.hasNextPage : page < totalPages, hasPreviousPage: typeof upstreamPageInfo.hasPreviousPage === 'boolean' ? upstreamPageInfo.hasPreviousPage : page > 1 },
    };
    if (requestId) result.requestId = requestId;
    return result;
  }

  async syncProducts(_input: { workspaceId: string }): Promise<ProductSelectionSyncResult> {
    if (!this.configured) return { provider: this.name, status: 'not_configured', itemCount: 0, categoryCount: 0, syncedAt: null, message: this.notConfiguredMessage };
    try {
      const { data: raw, requestId } = await this.fetchJson(this.endpoint('sync'), { method: 'POST', body: JSON.stringify({}) });
      const object = asObject(payloadOf(raw));
      const result: ProductSelectionSyncResult & { requestId?: string } = {
        provider: this.name,
        status: 'completed',
        itemCount: asNumber(object.itemCount),
        categoryCount: asNumber(object.categoryCount),
        syncedAt: typeof object.syncedAt === 'string' ? object.syncedAt : now(),
        message: typeof object.message === 'string' ? object.message : '巨量百应商品数据同步完成',
      };
      if (requestId) result.requestId = requestId;
      return result;
    } catch (error) {
      const result: ProductSelectionSyncResult & { errorCode?: string } = {
        provider: this.name,
        status: 'failed',
        itemCount: 0,
        categoryCount: 0,
        syncedAt: null,
        message: error instanceof Error ? error.message : '巨量百应数据同步失败',
      };
      if (error instanceof JuliangBaiyingProviderError) result.errorCode = error.code;
      return result;
    }
  }

  getSyncStatus(): ProductSelectionSyncStatus {
    return { provider: this.name, configured: this.configured, status: this.configured ? 'pending' : 'not_configured', itemCount: 0, categoryCount: 0, lastSyncedAt: null, message: this.configured ? '巨量百应已配置，等待首次同步' : this.notConfiguredMessage };
  }

  private ensureConfigured() {
    if (!this.configured) throw new JuliangBaiyingProviderError('NOT_CONFIGURED', this.notConfiguredMessage, { status: 503 });
  }

  private mapCategory(value: unknown, parentId: string | null, index: number, parentLevel?: ProductSelectionCategoryLevel): ProductSelectionCategory {
    const item = asObject(value);
    const children = arrayFrom(item.children, ['items', 'categories', 'list']);
    const level = item.level === 'industry' || item.level === 'category' || item.level === 'subcategory' || item.level === 'leaf' ? item.level : parentLevel === 'industry' ? 'category' : parentLevel === 'category' ? 'subcategory' : parentLevel === 'subcategory' ? 'leaf' : 'industry';
    const id = asString(item.id ?? item.value ?? item.code ?? item.name, `category-${index + 1}`);
    return { id, name: asString(item.name ?? item.label ?? item.title, id), parentId: item.parentId === null ? null : asString(item.parentId ?? parentId) || parentId, level, sortOrder: asNumber(item.sortOrder ?? item.sort ?? index), productCount: asNumber(item.productCount ?? item.count ?? item.total), ...(children.length ? { children: children.map((child, childIndex) => this.mapCategory(child, id, childIndex, level)) } : {}) };
  }

  private mapFilterOption(value: unknown, fallbackLevel: ProductSelectionCategoryLevel | undefined, index: number): ProductSelectionFilterOption {
    const item = asObject(value);
    const optionValue = asString(item.value ?? item.id ?? item.code ?? item.name, `option-${index + 1}`);
    return { value: optionValue, label: asString(item.label ?? item.name ?? item.title, optionValue), count: asNumber(item.count ?? item.productCount ?? item.total), ...(item.parentId !== undefined ? { parentId: item.parentId === null ? null : String(item.parentId) } : {}), ...(item.level === 'industry' || item.level === 'category' || item.level === 'subcategory' || item.level === 'leaf' ? { level: item.level } : fallbackLevel ? { level: fallbackLevel } : {}) };
  }

  private mapProduct(item: JsonObject, workspaceId: string, index: number): ProductSelectionProduct {
    const rawPath = item.categoryPath ?? item.category_path;
    const rawCategoryIds = item.categoryIds ?? item.category_ids;
    const path = Array.isArray(rawPath) ? rawPath.map(String) : [];
    const categoryIds = Array.isArray(rawCategoryIds) ? rawCategoryIds.map(String) : [];
    const metricsObject = asObject(item.metrics);
    const metrics = Object.fromEntries(Object.entries(metricsObject).map(([key, value]) => [key, asNumber(value)]));
    const metadata = asObject(item.metadata);
    const number = (...values: unknown[]) => values.map(asNumber).find((value) => value !== 0) ?? 0;
    return { id: asString(item.id ?? item.productId ?? item.itemId, `juliang-${index + 1}`), workspaceId, title: asString(item.title ?? item.name ?? item.productName, '巨量百应商品'), categoryPath: path, categoryIds, industry: asString(item.industry ?? path[0]), price: number(item.price), gmv: number(item.gmv, item.transactionAmount), sales: number(item.sales, item.salesCount), commissionRate: number(item.commissionRate, item.commission_rate), settlement: number(item.settlement, item.settlementAmount), conversionRate: number(item.conversionRate, item.conversion_rate), growth: number(item.growth), roi: number(item.roi), score: number(item.score), imageUrl: asString(item.imageUrl ?? item.image ?? item.cover), source: this.name, rank: asNumber(item.rank, index + 1), tags: Array.isArray(item.tags) ? item.tags.map(String) : [], metrics, metadata };
  }

  private async sleep(milliseconds: number): Promise<void> {
    const sleep = this.dependencies.sleep ?? ((delay: number) => new Promise<void>((resolve) => setTimeout(resolve, delay)));
    await sleep(milliseconds);
  }

  private retryDelay(retryIndex: number): number {
    const random = this.dependencies.random ?? Math.random;
    const base = this.retryBaseMs;
    const jitter = Math.floor(Math.max(0, random()) * Math.max(1, base));
    return base * (2 ** retryIndex) + jitter;
  }

  private async fetchJson(path: string, init: RequestInit = {}): Promise<{ data: unknown; requestId?: string }> {
    const base = process.env.JULIANG_BAIYING_BASE_URL?.trim().replace(/\/$/, '');
    if (!base) throw new JuliangBaiyingProviderError('NOT_CONFIGURED', this.notConfiguredMessage, { status: 503 });
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const token = process.env.JULIANG_BAIYING_ACCESS_TOKEN?.trim();
    if (token) headers.set('Authorization', `Bearer ${token}`);

    const maxRetries = this.maxRetries;
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await (this.dependencies.fetchImpl ?? fetch)(`${base}${path}`, { ...init, headers });
      } catch (error) {
        if (attempt < maxRetries) {
          await this.sleep(this.retryDelay(attempt));
          continue;
        }
        throw new JuliangBaiyingProviderError(
          'PLATFORM_UNAVAILABLE',
          `巨量百应接口请求失败：${error instanceof Error ? error.message : String(error)}`,
          { status: 502 },
        );
      }

      const text = await response.text();
      let data: unknown = {};
      let parseError: unknown;
      try {
        data = text ? JSON.parse(text) as unknown : {};
      } catch (error) {
        parseError = error;
      }

      const requestId = requestIdFrom(response, parseError ? undefined : data);
      this.lastRequestId = requestId;
      const object = asObject(data);
      const errorValue = object.error;
      const hasEnvelopeError = errorValue !== undefined && errorValue !== null && errorValue !== false;
      const hasError = !response.ok || hasEnvelopeError;
      const transient = response.status === 429 || response.status >= 500;

      if (parseError && transient && attempt < maxRetries) {
        await this.sleep(this.retryDelay(attempt));
        continue;
      }
      if (parseError) {
        throw new JuliangBaiyingProviderError(
          transient ? platformErrorCode(response.status) : 'PLATFORM_INVALID_RESPONSE',
          `巨量百应接口返回格式错误（HTTP ${response.status}）`,
          { status: response.status, requestId },
        );
      }
      if (hasError && transient && attempt < maxRetries) {
        await this.sleep(this.retryDelay(attempt));
        continue;
      }
      if (hasError) {
        const errorObject = asObject(errorValue);
        const message = asString(
          errorObject.message ?? errorObject.msg ?? object.message ?? errorValue,
          response.statusText || `HTTP ${response.status}`,
        );
        throw new JuliangBaiyingProviderError(
          platformErrorCode(response.status),
          `巨量百应接口请求失败（HTTP ${response.status}）：${message}`,
          { status: response.status, requestId },
        );
      }

      return { data, ...(requestId ? { requestId } : {}) };
    }
  }
}
