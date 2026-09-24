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
import type { JuliangBaiyingRuntimeConfig } from '../../settings/api-credentials.js';

const now = () => new Date().toISOString();
type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asObject = (value: unknown): JsonObject => isObject(value) ? value : {};
const asString = (value: unknown, fallback = '') => value === undefined || value === null ? fallback : String(value);
const asNumber = (value: unknown, fallback = 0) => { const parsed = typeof value === 'number' ? value : Number(value); return Number.isFinite(parsed) ? parsed : fallback; };
const ENVELOPE_KEYS = ['data', 'result', 'payload', 'response', 'body'] as const;

/**
 * 巨量百应不同接口的响应 envelope 不完全一致：有的使用 data，有的使用
 * result/payload，且网关可能再套一层 data。这里只解包有限层数，避免把商品
 * 对象内部的任意 data 字段误当成响应体。
 */
const payloadOf = (value: unknown, maxDepth = 5): unknown => {
  let current = value;
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (Array.isArray(current)) return current;
    const object = asObject(current);
    const key = ENVELOPE_KEYS.find((candidate) => object[candidate] !== undefined && object[candidate] !== null);
    if (!key) return current;
    current = object[key];
  }
  return current;
};

const arrayFrom = (value: unknown, keys: string[], maxDepth = 4): unknown[] => {
  if (Array.isArray(value)) return value;
  if (maxDepth <= 0) return [];
  const object = asObject(value);
  for (const key of keys) {
    const candidate = object[key];
    if (Array.isArray(candidate)) return candidate;
    if (isObject(candidate)) {
      const nested = arrayFrom(candidate, keys, maxDepth - 1);
      if (nested.length) return nested;
    }
  }
  for (const key of ENVELOPE_KEYS) {
    const candidate = object[key];
    if (candidate !== undefined && candidate !== null) {
      const nested = arrayFrom(candidate, keys, maxDepth - 1);
      if (nested.length) return nested;
    }
  }
  return [];
};

const firstString = (value: unknown, keys: string[], maxDepth = 5): string | undefined => {
  if (maxDepth < 0) return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstString(item, keys, maxDepth - 1);
      if (found) return found;
    }
    return undefined;
  }
  const object = asObject(value);
  for (const key of keys) {
    const candidate = object[key];
    if (candidate !== undefined && candidate !== null && String(candidate).trim()) return String(candidate).trim();
  }
  for (const key of ENVELOPE_KEYS) {
    const candidate = object[key];
    if (candidate !== undefined && candidate !== null) {
      const found = firstString(candidate, keys, maxDepth - 1);
      if (found) return found;
    }
  }
  return undefined;
};

type UpstreamBusinessError = { message?: string; code?: unknown };

const businessErrorFrom = (value: unknown, maxDepth = 5): UpstreamBusinessError | undefined => {
  if (maxDepth < 0 || value === null || value === undefined) return undefined;
  if (Array.isArray(value)) return undefined;
  const object = asObject(value);
  const error = object.error;
  if (error !== undefined && error !== null && error !== false && error !== '') {
    const errorObject = asObject(error);
    return { code: errorObject.code ?? errorObject.errorCode, message: asString(errorObject.message ?? errorObject.msg ?? errorObject.detail ?? error) };
  }
  if (object.success === false || object.status === 'error' || object.status === 'failed' || object.status === 'failure') {
    return { code: object.code ?? object.errorCode, message: asString(object.message ?? object.msg ?? object.detail) };
  }
  if (object.code !== undefined && object.code !== null && !['0', '200', 'ok', 'OK', 'success', 'SUCCESS'].includes(String(object.code))) {
    return { code: object.code, message: asString(object.message ?? object.msg ?? object.detail) };
  }
  for (const key of ENVELOPE_KEYS) {
    const candidate = object[key];
    if (candidate !== undefined && candidate !== null) {
      const nested = businessErrorFrom(candidate, maxDepth - 1);
      if (nested) return nested;
    }
  }
  return undefined;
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
  configResolver?: (workspaceId: string) => Promise<JuliangBaiyingRuntimeConfig>;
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
  return firstString(payload, ['requestId', 'request_id', 'requestID', 'traceId', 'trace_id', 'logId', 'log_id']);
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

  private async runtimeConfig(workspaceId: string): Promise<JuliangBaiyingRuntimeConfig> {
    if (this.dependencies.configResolver) return this.dependencies.configResolver(workspaceId);
    const enabled = process.env.JULIANG_BAIYING_ENABLED?.trim().toLowerCase() === 'true';
    const baseUrl = process.env.JULIANG_BAIYING_BASE_URL?.trim() ?? '';
    const accessToken = process.env.JULIANG_BAIYING_ACCESS_TOKEN?.trim() ?? '';
    return { enabled, baseUrl, accessToken, source: enabled || baseUrl || accessToken ? 'environment' : 'none' };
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
    const config = await this.runtimeConfig(input.workspaceId);
    this.ensureConfigured(config);
    const { data: raw, requestId } = await this.fetchJson(queryPath(this.endpoint('categories'), { industry: input.industry, parentId: input.parentId }), {}, config);
    const payload = payloadOf(raw);
    const directItems = arrayFrom(payload, ['items', 'categories', 'categoryTree', 'category_tree', 'list']);
    const mappedItems = directItems.map((item, index) => this.mapCategory(item, null, index));
    // 上游有时返回嵌套树，有时返回带 parentId 的扁平数组。统一重建成树，
    // 这样 /categories 的 items 和四级平铺选项都不会因为返回结构不同而缺级。
    const result = this.buildCategoryTree(mappedItems);
    return Object.assign(result, requestId ? { requestId } : {});
  }

  async getFilterOptions(input: { workspaceId: string; industry?: string; categoryPath?: string[] }): Promise<ProductSelectionFilterOptions> {
    const config = await this.runtimeConfig(input.workspaceId);
    this.ensureConfigured(config);
    const { data: raw, requestId } = await this.fetchJson(queryPath(this.endpoint('filterOptions'), { industry: input.industry, categoryPath: input.categoryPath?.length ? input.categoryPath.join(',') : undefined }), {}, config);
    const payload = payloadOf(raw);
    const object = asObject(payload);
    const optionPayload = asObject(payloadOf(object.filterOptions ?? object.filter_options ?? object.options ?? payload));
    const optionList = (key: string, aliases: string[], level?: ProductSelectionCategoryLevel): ProductSelectionFilterOption[] => {
      const candidates = [key, ...aliases].map((candidate) => optionPayload[candidate]);
      const raw = candidates.find((candidate) => arrayFrom(candidate, ['items', 'options', 'list']).length)
        ?? candidates.find((candidate) => candidate !== undefined);
      return arrayFrom(raw, ['items', 'options', 'list']).map((item, index) => this.mapFilterOption(item, level, index));
    };
    // 有些上游只返回 categoryTree，不返回四组平铺选项。先读取显式选项，
    // 缺少的层级再从树中展开，避免 /filter-options 因响应结构不同而出现空级联。
    const treeOptions = this.categoryOptionsFromTree(optionPayload, payload);
    const optionsOrTree = (explicit: ProductSelectionFilterOption[], level: ProductSelectionCategoryLevel) => explicit.length ? explicit : treeOptions[level];
    const result: ProductSelectionFilterOptions & { requestId?: string } = {
      industries: optionsOrTree(optionList('industries', ['industry'], 'industry'), 'industry'),
      categories: optionsOrTree(optionList('categories', ['category'], 'category'), 'category'),
      subcategories: optionsOrTree(optionList('subcategories', ['subCategories', 'subcategory'], 'subcategory'), 'subcategory'),
      leafCategories: optionsOrTree(optionList('leafCategories', ['leaf_categories', 'leaf'], 'leaf'), 'leaf'),
      periods: optionList('periods', ['period'], undefined),
      leaderboards: optionList('leaderboards', ['leaderboard'], undefined),
      gmvRanges: optionList('gmvRanges', ['gmv_ranges', 'gmvRange'], undefined),
      source: this.name,
      syncedAt: typeof optionPayload.syncedAt === 'string' ? optionPayload.syncedAt : now(),
    };
    if (requestId) result.requestId = requestId;
    return result;
  }

  async searchProducts(input: ProductSelectionFilters): Promise<ProductSelectionSearchResult> {
    const config = await this.runtimeConfig(input.workspaceId);
    this.ensureConfigured(config);
    const { data: raw, requestId } = await this.fetchJson(queryPath(this.endpoint('products'), { page: String(input.page), pageSize: String(input.pageSize), industry: input.industry, keyword: input.keyword, leaderboard: input.leaderboard, period: input.period, gmvRange: input.gmvRange, categoryPath: input.categoryPath?.length ? input.categoryPath.join(',') : undefined }), {}, config);
    const payload = payloadOf(raw);
    const object = asObject(payload);
    const items = arrayFrom(payload, ['items', 'products', 'productList', 'product_list', 'list']);
    const upstreamPageInfo = asObject(object.pageInfo ?? object.page_info ?? object.pagination ?? object.paginationInfo);
    const page = asNumber(object.page ?? object.currentPage ?? object.current_page ?? upstreamPageInfo.page ?? upstreamPageInfo.currentPage, input.page);
    const pageSize = asNumber(object.pageSize ?? object.page_size ?? upstreamPageInfo.pageSize ?? upstreamPageInfo.page_size, input.pageSize);
    const total = asNumber(object.total ?? object.totalCount ?? object.total_count ?? upstreamPageInfo.total ?? upstreamPageInfo.totalCount, items.length);
    const totalPages = asNumber(object.totalPages ?? object.total_pages ?? upstreamPageInfo.totalPages ?? upstreamPageInfo.total_pages, total === 0 ? 0 : Math.ceil(total / pageSize));
    const result: ProductSelectionSearchResult & { requestId?: string } = {
      items: items.map((item, index) => this.mapProduct(asObject(item), input.workspaceId, index)),
      total,
      page,
      pageSize,
      source: this.name,
      fallback: object.fallback === true,
      ...(typeof object.fallbackReason === 'string' ? { fallbackReason: object.fallbackReason } : {}),
      syncedAt: typeof object.syncedAt === 'string' ? object.syncedAt : now(),
      pageInfo: { page, pageSize, totalPages, hasNextPage: typeof (upstreamPageInfo.hasNextPage ?? upstreamPageInfo.has_next_page) === 'boolean' ? (upstreamPageInfo.hasNextPage ?? upstreamPageInfo.has_next_page) as boolean : page < totalPages, hasPreviousPage: typeof (upstreamPageInfo.hasPreviousPage ?? upstreamPageInfo.has_previous_page) === 'boolean' ? (upstreamPageInfo.hasPreviousPage ?? upstreamPageInfo.has_previous_page) as boolean : page > 1 },
    };
    if (requestId) result.requestId = requestId;
    return result;
  }

  async syncProducts(input: { workspaceId: string }): Promise<ProductSelectionSyncResult> {
    const config = await this.runtimeConfig(input.workspaceId);
    if (!config.enabled || !config.baseUrl || !config.accessToken) return { provider: this.name, status: 'not_configured', itemCount: 0, categoryCount: 0, syncedAt: null, message: this.notConfiguredMessage };
    try {
      const { data: raw, requestId } = await this.fetchJson(this.endpoint('sync'), { method: 'POST', body: JSON.stringify({}) }, config);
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
    const configured = process.env.JULIANG_BAIYING_ENABLED?.trim().toLowerCase() === 'true'
      && Boolean(process.env.JULIANG_BAIYING_BASE_URL?.trim())
      && Boolean(process.env.JULIANG_BAIYING_ACCESS_TOKEN?.trim());
    return { provider: this.name, configured, status: configured ? 'pending' : 'not_configured', itemCount: 0, categoryCount: 0, lastSyncedAt: null, message: configured ? '巨量百应已配置，等待首次同步' : this.notConfiguredMessage };
  }

  private ensureConfigured(config: JuliangBaiyingRuntimeConfig) {
    if (!config.enabled || !config.baseUrl || !config.accessToken) throw new JuliangBaiyingProviderError('NOT_CONFIGURED', this.notConfiguredMessage, { status: 503 });
  }

  private buildCategoryTree(items: ProductSelectionCategory[]): ProductSelectionCategory[] {
    const byId = new Map<string, ProductSelectionCategory>();
    const all: ProductSelectionCategory[] = [];
    const visit = (item: ProductSelectionCategory) => {
      if (byId.has(item.id)) return;
      const normalized: ProductSelectionCategory = { ...item };
      delete normalized.children;
      byId.set(normalized.id, normalized);
      all.push(normalized);
      for (const child of item.children ?? []) visit(child);
    };
    items.forEach(visit);

    const roots: ProductSelectionCategory[] = [];
    for (const item of all) {
      const parent = item.parentId ? byId.get(item.parentId) : undefined;
      if (parent && parent.id !== item.id) {
        parent.children = [...(parent.children ?? []), item];
      } else {
        roots.push(item);
      }
    }
    return roots;
  }

  private categoryOptionsFromTree(...values: unknown[]): Record<ProductSelectionCategoryLevel, ProductSelectionFilterOption[]> {
    const result: Record<ProductSelectionCategoryLevel, ProductSelectionFilterOption[]> = {
      industry: [],
      category: [],
      subcategory: [],
      leaf: [],
    };
    const seen = new Set<string>();
    const roots = values.flatMap((value) => arrayFrom(value, ['categoryTree', 'category_tree', 'category_tree_list', 'categories'], 4));
    const visit = (value: unknown, parentId: string | null, parentLevel: ProductSelectionCategoryLevel | undefined, index: number) => {
      const item = asObject(value);
      const levelValue = item.level ?? item.categoryLevel ?? item.category_level ?? item.type;
      const level: ProductSelectionCategoryLevel = levelValue === 'industry' || levelValue === 'category' || levelValue === 'subcategory' || levelValue === 'leaf'
        ? levelValue
        : parentLevel === 'industry'
          ? 'category'
          : parentLevel === 'category'
            ? 'subcategory'
            : parentLevel === 'subcategory'
              ? 'leaf'
              : 'industry';
      const id = asString(item.id ?? item.value ?? item.code ?? item.categoryId ?? item.category_id ?? item.name, `category-option-${index + 1}`);
      const name = asString(item.name ?? item.label ?? item.title, id);
      const key = `${level}:${id}`;
      if (!seen.has(key)) {
        seen.add(key);
        result[level].push({
          value: id,
          label: name,
          count: asNumber(item.productCount ?? item.product_count ?? item.count ?? item.total),
          parentId: item.parentId === null || item.parent_id === null ? null : asString(item.parentId ?? item.parent_id ?? parentId) || parentId,
          level,
        });
      }
      const children = arrayFrom(item.children, ['items', 'categories', 'list']);
      children.forEach((child, childIndex) => visit(child, id, level, childIndex));
    };
    roots.forEach((root, index) => visit(root, null, undefined, index));
    return result;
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
    return { id: optionValue, value: optionValue, label: asString(item.label ?? item.name ?? item.title, optionValue), count: asNumber(item.count ?? item.productCount ?? item.total), ...(item.parentId !== undefined ? { parentId: item.parentId === null ? null : String(item.parentId) } : {}), ...(item.level === 'industry' || item.level === 'category' || item.level === 'subcategory' || item.level === 'leaf' ? { level: item.level } : fallbackLevel ? { level: fallbackLevel } : {}) };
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

  private async fetchJson(path: string, init: RequestInit = {}, config: JuliangBaiyingRuntimeConfig): Promise<{ data: unknown; requestId?: string }> {
    const base = config.baseUrl.trim().replace(/\/$/, '');
    if (!base) throw new JuliangBaiyingProviderError('NOT_CONFIGURED', this.notConfiguredMessage, { status: 503 });
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const token = config.accessToken.trim();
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
      const errorEnvelope = parseError ? undefined : businessErrorFrom(data);
      const hasError = !response.ok || Boolean(errorEnvelope);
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
        const message = asString(
          errorEnvelope?.message ?? response.statusText,
          `HTTP ${response.status}`,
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
