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
import type { DoubaoSearchRuntimeConfig } from '../../settings/api-credentials.js';
import { computeProductSelectionScore } from '../scoring.js';
import { importedCategories, importedCount, importedFilterOptions, searchImportedProducts } from './imported-product-store.js';

const now = () => new Date().toISOString();
type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asObject = (value: unknown): JsonObject => isObject(value) ? value : {};
const asString = (value: unknown, fallback = '') => value === undefined || value === null ? fallback : String(value).trim();
const asNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') value = value.replace(/[%￥¥,，]/g, '');
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const first = (...values: unknown[]) => values.find((value) => value !== undefined && value !== null && String(value).trim() !== '');
const sourceUrlOf = (item: JsonObject): string => asString(first(item.sourceUrl, item.source_url, item.url, item.productUrl, item.product_url));
const uniqueHttpUrls = (values: unknown[]): string[] => [...new Set(values.map((value) => asString(value)).filter((value) => /^https?:\/\//i.test(value)))];
const arrayFrom = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  const object = asObject(value);
  for (const key of ['items', 'products', 'productList', 'product_list', 'categories', 'list']) {
    if (Array.isArray(object[key])) return object[key] as unknown[];
  }
  for (const key of ['data', 'result', 'payload', 'response']) {
    const nested = arrayFrom(object[key]);
    if (nested.length) return nested;
  }
  return [];
};

export type DoubaoSearchProviderErrorCode = 'NOT_CONFIGURED' | 'PLATFORM_UNAVAILABLE' | 'PLATFORM_UNAUTHORIZED' | 'PLATFORM_RATE_LIMITED' | 'PLATFORM_INVALID_RESPONSE';

export class DoubaoSearchProviderError extends Error {
  readonly code: DoubaoSearchProviderErrorCode;
  readonly status?: number;
  readonly requestId?: string;

  constructor(code: DoubaoSearchProviderErrorCode, message: string, options: { status?: number; requestId?: string } = {}) {
    super(message);
    this.name = 'DoubaoSearchProviderError';
    this.code = code;
    this.status = options.status;
    this.requestId = options.requestId;
  }
}

type Dependencies = {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
};

function parseJsonContent(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(text) as unknown; } catch { throw new DoubaoSearchProviderError('PLATFORM_INVALID_RESPONSE', '豆包返回内容不是严格 JSON'); }
}

function contentFromResponse(raw: unknown): { content: unknown; sourceUrls: string[] } {
  const object = asObject(raw);
  const choices = Array.isArray(object.choices) ? object.choices : [];
  const firstChoice = asObject(choices[0]);
  const message = asObject(firstChoice.message);
  const output = Array.isArray(object.output) ? object.output : [];
  const messageOutput = output.find((entry) => asObject(entry).type === 'message');
  const messageObject = asObject(messageOutput);
  const contentParts = Array.isArray(messageObject.content) ? messageObject.content : [];
  const outputText = contentParts.find((entry) => asObject(entry).type === 'output_text');
  const annotations = contentParts.flatMap((entry) => {
    const part = asObject(entry);
    return Array.isArray(part.annotations) ? part.annotations : [];
  });
  const searchResults = output.flatMap((entry) => {
    const part = asObject(entry);
    if (part.type !== 'web_search_tool_result') return [];
    return Array.isArray(part.content) ? part.content : [];
  });
  const sourceUrls = uniqueHttpUrls([
    ...annotations.map((entry) => asObject(entry).url),
    ...searchResults.map((entry) => asObject(entry).url),
  ]);
  if (outputText) return { content: asObject(outputText).text ?? '', sourceUrls };
  if (messageOutput) return { content: messageObject.content ?? messageObject.text ?? '', sourceUrls };
  return {
    content: message.content ?? firstChoice.text ?? object.content ?? object.data ?? raw,
    sourceUrls,
  };
}

export class DoubaoSearchProductDataProvider implements ProductDataProvider {
  readonly name = 'doubao_search' as const;
  private lastSyncedAt: string | null = null;
  private lastItemCount = 0;
  private lastCategoryCount = 0;
  private readonly dependencies: Dependencies;
  private readonly configResolver?: (workspaceId: string) => Promise<DoubaoSearchRuntimeConfig>;

  constructor(input: { configResolver?: (workspaceId: string) => Promise<DoubaoSearchRuntimeConfig>; dependencies?: Dependencies } = {}) {
    this.configResolver = input.configResolver;
    this.dependencies = input.dependencies ?? {};
  }

  private async runtimeConfig(workspaceId: string): Promise<DoubaoSearchRuntimeConfig> {
    if (this.configResolver) return this.configResolver(workspaceId);
    const baseUrl = process.env.DOUBAO_SEARCH_BASE_URL?.trim() ?? '';
    const apiKey = process.env.DOUBAO_SEARCH_API_KEY?.trim() ?? '';
    const model = process.env.DOUBAO_SEARCH_MODEL?.trim() ?? '';
    const endpoint = process.env.DOUBAO_SEARCH_ENDPOINT?.trim() || '/responses';
    return {
      enabled: process.env.DOUBAO_SEARCH_ENABLED?.trim().toLowerCase() === 'true' && Boolean(baseUrl && apiKey && model),
      baseUrl, apiKey, model, endpoint,
      timeoutMs: Number(process.env.DOUBAO_SEARCH_TIMEOUT_MS ?? 120000),
      maxRetries: Number(process.env.DOUBAO_SEARCH_MAX_RETRIES ?? 2),
      source: baseUrl || apiKey || model ? 'environment' : 'none',
    };
  }

  private ensureConfigured(config: DoubaoSearchRuntimeConfig): void {
    if (!config.enabled || !config.baseUrl || !config.apiKey || !config.model) {
      throw new DoubaoSearchProviderError('NOT_CONFIGURED', '豆包联网采集尚未配置 Base URL、API Key、Model 或启用开关', { status: 503 });
    }
  }

  async getSyncStatus(input?: { workspaceId?: string }): Promise<ProductSelectionSyncStatus> {
    const imported = await importedCount(input?.workspaceId ?? '20000000-0000-0000-0000-000000000001');
    if (imported.itemCount > 0) {
      return { provider: this.name, configured: true, status: 'ready', itemCount: imported.itemCount, categoryCount: imported.categoryCount, lastSyncedAt: this.lastSyncedAt, message: `已读取豆包浏览器采集数据，共 ${imported.itemCount} 条商品` };
    }
    const configured = process.env.DOUBAO_SEARCH_ENABLED?.trim().toLowerCase() === 'true'
      && Boolean(process.env.DOUBAO_SEARCH_BASE_URL?.trim() && process.env.DOUBAO_SEARCH_API_KEY?.trim() && process.env.DOUBAO_SEARCH_MODEL?.trim());
    return {
      provider: this.name,
      configured,
      status: configured ? 'ready' : 'not_configured',
      itemCount: this.lastItemCount,
      categoryCount: this.lastCategoryCount,
      lastSyncedAt: this.lastSyncedAt,
      message: configured ? '豆包联网采集已配置' : '豆包联网采集未配置',
    };
  }

  async getCategories(input: { workspaceId: string; parentId?: string; industry?: string }): Promise<ProductSelectionCategory[]> {
    const imported = await importedCategories(input.workspaceId);
    if (imported) {
      if (input.parentId) return [];
      return input.industry ? imported.filter((item) => item.name === input.industry) : imported;
    }
    const result = await this.ask(input.workspaceId, 'categories', { industry: input.industry, parentId: input.parentId });
    const items = arrayFrom(result.data);
    this.lastCategoryCount = items.length;
    return items.map((item, index) => {
      const object = asObject(item);
      const level = String(object.level ?? 'category') as ProductSelectionCategoryLevel;
      return { id: asString(first(object.id, object.value), `doubao-category-${index + 1}`), name: asString(first(object.name, object.label), '未命名类目'), parentId: (object.parentId ?? null) as string | null, level, sortOrder: index, productCount: asNumber(object.productCount ?? object.count) ?? 0 };
    });
  }

  async getFilterOptions(input: { workspaceId: string; industry?: string; categoryPath?: string[] }): Promise<ProductSelectionFilterOptions> {
    const imported = await importedFilterOptions(input.workspaceId);
    if (imported) return imported;
    const result = await this.ask(input.workspaceId, 'filter_options', input);
    const object = asObject(result.data);
    const options = (key: string, level?: ProductSelectionCategoryLevel): ProductSelectionFilterOption[] => arrayFrom(object[key]).map((item, index) => {
      const entry = asObject(item);
      return { id: asString(first(entry.id, entry.value), `doubao-option-${key}-${index + 1}`), value: asString(first(entry.value, entry.id, entry.name)), label: asString(first(entry.label, entry.name, entry.value)), count: asNumber(entry.count ?? entry.productCount) ?? 0, parentId: (entry.parentId ?? null) as string | null, ...(level ? { level } : {}) };
    });
    return { industries: options('industries', 'industry'), categories: options('categories', 'category'), subcategories: options('subcategories', 'subcategory'), leafCategories: options('leafCategories', 'leaf'), periods: options('periods'), leaderboards: options('leaderboards'), gmvRanges: options('gmvRanges'), source: this.name, syncedAt: result.collectedAt };
  }

  async searchProducts(input: ProductSelectionFilters): Promise<ProductSelectionSearchResult> {
    const imported = await searchImportedProducts(input);
    if (imported) {
      this.lastItemCount = imported.items.length;
      this.lastSyncedAt = imported.syncedAt;
      return imported;
    }
    const result = await this.ask(input.workspaceId, 'products', input);
    const items = arrayFrom(result.data).map((item, index) => this.mapProduct(asObject(item), input.workspaceId, index, result));
    const pageValue = asNumber(asObject(result.data).page);
    const pageSizeValue = asNumber(asObject(result.data).pageSize);
    const totalValue = asNumber(asObject(result.data).total);
    const page = Math.max(1, pageValue ?? input.page);
    const pageSize = Math.max(1, pageSizeValue ?? input.pageSize);
    const total = Math.max(items.length, totalValue ?? items.length);
    this.lastItemCount = items.length;
    this.lastSyncedAt = result.collectedAt;
    return { items, total, page, pageSize, source: this.name, fallback: false, syncedAt: result.collectedAt, pageInfo: { page, pageSize, totalPages: total ? Math.ceil(total / pageSize) : 0, hasNextPage: page * pageSize < total, hasPreviousPage: page > 1 } };
  }

  async syncProducts(input: { workspaceId: string }): Promise<ProductSelectionSyncResult> {
    const imported = await importedCount(input.workspaceId);
    if (imported.itemCount > 0) {
      this.lastItemCount = imported.itemCount;
      this.lastCategoryCount = imported.categoryCount;
      this.lastSyncedAt = now();
      return { provider: this.name, status: 'completed', itemCount: imported.itemCount, categoryCount: imported.categoryCount, syncedAt: this.lastSyncedAt, message: `已使用已导入的豆包采集数据，共 ${imported.itemCount} 条商品` };
    }
    const result = await this.ask(input.workspaceId, 'sync', { page: 1, pageSize: 100 });
    const items = arrayFrom(result.data);
    this.lastItemCount = items.length;
    this.lastSyncedAt = result.collectedAt;
    return { provider: this.name, status: 'completed', itemCount: items.length, categoryCount: this.lastCategoryCount, syncedAt: result.collectedAt, message: `豆包联网采集完成，共 ${items.length} 条` };
  }

  private mapProduct(item: JsonObject, workspaceId: string, index: number, result: { collectedAt: string; rawResponse: unknown }): ProductSelectionProduct {
    const sourceUrl = sourceUrlOf(item);
    const categoryPath = Array.isArray(item.categoryPath ?? item.category_path) ? ((item.categoryPath ?? item.category_path) as unknown[]).map(String) : [];
    const metadata = asObject(item.metadata);
    const recentMonth = asNumber(first(item.recentMonthSettlementWan, item.recent_month_settlement_wan, item.monthSettlementWan));
    const recentWeek = asNumber(first(item.recentWeekSettlementWan, item.recent_week_settlement_wan, item.weekSettlementWan));
    const categorySettlement = asNumber(first(item.categorySettlementWan, item.category_settlement_wan, item.settlement));
    const playCountK = asNumber(first(item.totalPlayCountK, item.total_play_count_k, item.playCountK, item.viewsK));
    const categoryRank = asNumber(first(item.categoryRank, item.category_rank, item.rank));
    const categoryEfficiencyRank = asNumber(first(item.categoryEfficiencyRank, item.category_efficiency_rank));
    const scoring = computeProductSelectionScore({ recentMonthSettlementWan: recentMonth, recentWeekSettlementWan: recentWeek, categorySettlementWan: categorySettlement, totalPlayCountK: playCountK, categoryEfficiencyRank });
    const missingFields = [...new Set([...(scoring.missingFields), ...(!sourceUrl ? ['sourceUrl'] : [])])];
    const dataQuality = missingFields.length ? 'partial' : 'complete';
    return {
      id: asString(first(item.id, item.productId, item.itemId), `doubao-${index + 1}`), workspaceId,
      title: asString(first(item.title, item.name, item.productName), '未命名商品'), categoryPath,
      categoryIds: Array.isArray(item.categoryIds ?? item.category_ids) ? ((item.categoryIds ?? item.category_ids) as unknown[]).map(String) : [], industry: asString(first(item.industry, categoryPath[0])),
      price: asNumber(first(item.price, item.salePrice)), gmv: asNumber(first(item.gmv, item.transactionAmount)), sales: asNumber(first(item.sales, item.salesCount)), commissionRate: asNumber(first(item.commissionRate, item.commission_rate)), settlement: asNumber(first(item.settlement, item.settlementAmount)), conversionRate: asNumber(first(item.conversionRate, item.conversion_rate)), growth: asNumber(item.growth), roi: asNumber(item.roi), score: scoring.total, imageUrl: asString(first(item.imageUrl, item.image, item.cover)) || null, source: this.name, rank: categoryRank, tags: Array.isArray(item.tags) ? item.tags.map(String) : [], metrics: { ...asObject(item.metrics), recentMonthSettlementWan: recentMonth, recentWeekSettlementWan: recentWeek, categorySettlementWan: categorySettlement, totalPlayCountK: playCountK, categoryRank, categoryEfficiencyRank: scoring.categoryEfficiencyRank, categorySettlementPerThousandPlays: scoring.categorySettlementPerThousandPlays, score: scoring.total }, metadata: { ...metadata, source: this.name, sourceUrl, sourceUrls: sourceUrl ? [sourceUrl] : [], collectedAt: result.collectedAt, dataQuality, missingFields, scoring, rawResponse: result.rawResponse },
    };
  }

  private async ask(workspaceId: string, kind: string, input: unknown): Promise<{ data: unknown; collectedAt: string; rawResponse: unknown }> {
    const config = await this.runtimeConfig(workspaceId);
    this.ensureConfigured(config);
    const collectedAt = now();
    const prompt = `你是联网商品数据采集器。请仅返回严格 JSON，不要 Markdown，不要解释。任务类型：${kind}。请求参数：${JSON.stringify(input)}。\n商品任务必须返回 items 数组，每条商品必须包含 title、sourceUrl（http/https，必须来自搜索结果）、imageUrl（没有就留空）、recentMonthSettlementWan、recentWeekSettlementWan、categorySettlementWan、totalPlayCountK，以及按类目结算金额/千次播放量计算出的 categoryEfficiencyRank（如能根据完整类目数据计算）；不要把视频榜单 rank 当成效率排名。另请返回 videoSettlementYuan 和 creatorFollowers（可核验时）。price、gmv、sales、commissionRate、settlement、conversionRate、growth、roi、categoryPath、categoryIds、tags。只返回能从联网搜索结果和公开网页核验的数据，不要估算、不要编造；未知数字写 null。`;
    const isResponsesApi = /(?:^|\/)responses(?:\?|$)/i.test(config.endpoint);
    const body = isResponsesApi
      ? { model: config.model, tools: [{ type: 'web_search', max_keyword: 2 }], input: [{ role: 'user', content: [{ type: 'input_text', text: `${prompt}\n请在最终 JSON 中为每条商品保留对应的 sourceUrl。` }] }] }
      : { model: config.model, temperature: 0, messages: [{ role: 'system', content: '你只输出 JSON。数据必须来自联网检索结果，并保留来源 URL。' }, { role: 'user', content: prompt }] };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(1_000, config.timeoutMs || 120_000));
    try {
      const response = await this.requestWithRetry(config, body, controller.signal);
      const extracted = contentFromResponse(response);
      const data = parseJsonContent(extracted.content);
      return { data, collectedAt, rawResponse: { response, sourceUrls: extracted.sourceUrls } };
    } finally { clearTimeout(timeout); }
  }

  private async requestWithRetry(config: DoubaoSearchRuntimeConfig, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const base = config.baseUrl.replace(/\/$/, '');
    const endpoint = config.endpoint.startsWith('/') ? config.endpoint : `/${config.endpoint}`;
    const maxRetries = Math.max(0, Math.min(5, config.maxRetries ?? 2));
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await (this.dependencies.fetchImpl ?? fetch)(`${base}${endpoint}`, { method: 'POST', signal, headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` }, body: JSON.stringify(body) });
        const text = await response.text();
        let parsed: unknown = {};
        try { parsed = text ? JSON.parse(text) : {}; } catch { throw new DoubaoSearchProviderError('PLATFORM_INVALID_RESPONSE', '豆包接口返回不是 JSON', { status: response.status }); }
        if (response.ok) return parsed;
        const retryable = response.status === 429 || response.status >= 500;
        if (retryable && attempt < maxRetries) { await new Promise((resolve) => setTimeout(resolve, 250 * (2 ** attempt))); continue; }
        const code = response.status === 401 || response.status === 403 ? 'PLATFORM_UNAUTHORIZED' : response.status === 429 ? 'PLATFORM_RATE_LIMITED' : response.status >= 500 ? 'PLATFORM_UNAVAILABLE' : 'PLATFORM_INVALID_RESPONSE';
        throw new DoubaoSearchProviderError(code, `豆包接口请求失败（HTTP ${response.status}）`, { status: response.status });
      } catch (error) {
        if (error instanceof DoubaoSearchProviderError) throw error;
        if (attempt < maxRetries) { await new Promise((resolve) => setTimeout(resolve, 250 * (2 ** attempt))); continue; }
        throw new DoubaoSearchProviderError('PLATFORM_UNAVAILABLE', `豆包接口请求失败：${error instanceof Error ? error.message : String(error)}`, { status: 502 });
      }
    }
  }
}
