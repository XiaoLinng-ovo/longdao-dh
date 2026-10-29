import type { ProductDataProvider, ProductSelectionCategory, ProductSelectionFilterOptions, ProductSelectionFilters, ProductSelectionSearchResult, ProductSelectionSyncResult, ProductSelectionSyncStatus, ProductSelectionSource } from './types.js';
import { MockProductDataProvider } from './providers/mock-provider.js';
import { JuliangBaiyingProductDataProvider } from './providers/juliang-baiying-provider.js';
import { DoubaoSearchProductDataProvider } from './providers/doubao-search-provider.js';
import {
  materializeSelectionProducts,
  type SelectionMaterializationFailure,
  type SelectionMaterializationStatus,
} from './persistence.js';
import { getWorkspaceSetting } from '../settings/service.js';
import { resolveJuliangBaiyingRuntimeConfig, resolveDoubaoSearchRuntimeConfig } from '../settings/api-credentials.js';

const mockProvider = new MockProductDataProvider();
const juliangProvider = new JuliangBaiyingProductDataProvider({
  configResolver: resolveJuliangBaiyingRuntimeConfig,
});
const doubaoProvider = new DoubaoSearchProductDataProvider({
  configResolver: resolveDoubaoSearchRuntimeConfig,
});

const normalizeText = (value?: string) => {
  const normalized = value?.trim();
  return normalized && !normalized.startsWith('全部') ? normalized : undefined;
};

const normalizePath = (path?: string[]) => {
  const values = (path ?? [])
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value && !value.startsWith('全部'));
  return values.length ? values : undefined;
};

export type ProductSelectionSearchResultWithMaterialization = ProductSelectionSearchResult & {
  materializationStatus: SelectionMaterializationStatus;
  materializationFailures?: SelectionMaterializationFailure[];
  materializationOutboxError?: { errorCode: string; message: string };
};

/**
 * 判断巨量百应是否具备发起真实请求所需的最小配置。
 *
 * 这里只负责数据源选择，不会在巨量百应未配置时把请求改写成 Mock。
 * 显式选择 juliang_baiying 仍会由真实 Provider 返回 NOT_CONFIGURED，
 * 这样开发环境可以使用明确标记为 mock 的演示链路，同时不会伪装成真实平台数据。
 */
export function isJuliangBaiyingConfigured(): boolean {
  return process.env.JULIANG_BAIYING_ENABLED?.trim().toLowerCase() === 'true'
    && Boolean(process.env.JULIANG_BAIYING_BASE_URL?.trim())
    && Boolean(process.env.JULIANG_BAIYING_ACCESS_TOKEN?.trim());
}

/**
 * 解析默认选品数据源。
 *
 * 优先级：显式环境变量 > 环境安全默认值。
 * - 显式设置 mock 或 juliang_baiying 时严格按配置执行；
 * - 非生产环境未配置巨量百应时默认使用 Mock，返回 source=mock；
 * - 生产环境未配置默认值时默认使用真实 Provider，未配置凭据会明确报错。
 */
export function defaultProductSelectionSource(): ProductSelectionSource {
  const configured = process.env.PRODUCT_SELECTION_DEFAULT_SOURCE?.trim().toLowerCase();
  if (configured === 'mock' || configured === 'juliang_baiying' || configured === 'doubao_search') return configured;
  return 'doubao_search';
}

/** 返回 undefined 表示调用方传入了非法数据源，路由层应返回 400。 */
export function productSelectionSource(value?: string | null): ProductSelectionSource | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized || normalized === 'default') return defaultProductSelectionSource();
  if (normalized === 'mock' || normalized === 'juliang_baiying' || normalized === 'doubao_search') return normalized;
  return undefined;
}

/**
 * Resolve the workspace preference first, then fall back to environment defaults.
 * Explicit request values still win so callers can compare real and mock sources.
 */
export async function resolveProductSelectionSource(
  workspaceId: string,
  value?: string | null,
): Promise<ProductSelectionSource> {
  const normalized = value?.trim().toLowerCase();
  if (normalized && normalized !== 'default') {
    const explicit = productSelectionSource(normalized);
    if (!explicit) throw new Error('INVALID_PRODUCT_SELECTION_SOURCE');
    return explicit;
  }

  const settings = await getWorkspaceSetting(workspaceId, 'data-sources');
  return settings.productSelectionSource ?? defaultProductSelectionSource();
}

export function getProductSelectionProvider(source?: ProductSelectionSource): ProductDataProvider {
  const resolved = source ?? defaultProductSelectionSource();
  if (resolved === 'juliang_baiying') return juliangProvider;
  if (resolved === 'doubao_search') return doubaoProvider;
  return mockProvider;
}

export async function getCategories(input: { workspaceId: string; parentId?: string; industry?: string; source?: ProductSelectionSource }) {
  return getProductSelectionProvider(input.source).getCategories({ ...input, industry: normalizeText(input.industry), parentId: normalizeText(input.parentId) });
}

export async function getFilterOptions(input: { workspaceId: string; industry?: string; categoryPath?: string[]; source?: ProductSelectionSource }): Promise<ProductSelectionFilterOptions> {
  return getProductSelectionProvider(input.source).getFilterOptions({ ...input, industry: normalizeText(input.industry), categoryPath: normalizePath(input.categoryPath) });
}

/**
 * 搜索选品数据，并在数据库可用时把当前页商品物化为真实 products 记录。
 * 每个商品独立事务提交；失败商品不会返回外部 ID 冒充真实 products.id。
 */
export async function searchProducts(input: ProductSelectionFilters): Promise<ProductSelectionSearchResultWithMaterialization> {
  const normalized: ProductSelectionFilters = {
    ...input,
    industry: normalizeText(input.industry),
    categoryPath: normalizePath(input.categoryPath),
    category: normalizeText(input.category),
    subcategory: normalizeText(input.subcategory),
    leafCategory: normalizeText(input.leafCategory),
    keyword: normalizeText(input.keyword),
    leaderboard: normalizeText(input.leaderboard),
    period: normalizeText(input.period),
    gmvRange: normalizeText(input.gmvRange),
  };
  const result = await getProductSelectionProvider(input.source).searchProducts(normalized);
  const materialization = await materializeSelectionProducts(input.workspaceId, result.items);
  const response: ProductSelectionSearchResultWithMaterialization = {
    ...result,
    items: materialization.items,
    materializationStatus: materialization.status,
    ...(materialization.failures.length > 0 ? { materializationFailures: materialization.failures } : {}),
    ...(materialization.outboxError ? { materializationOutboxError: materialization.outboxError } : {}),
  };
  return response;
}

export async function syncProducts(input: { workspaceId: string; source?: ProductSelectionSource }): Promise<ProductSelectionSyncResult> {
  return getProductSelectionProvider(input.source).syncProducts(input);
}

export async function getSyncStatus(workspaceId: string, source?: ProductSelectionSource): Promise<ProductSelectionSyncStatus> {
  return await getProductSelectionProvider(source).getSyncStatus({ workspaceId });
}

export function getProductSelectionProviders() {
  return [mockProvider, juliangProvider, doubaoProvider];
}

export type { ProductSelectionCategory };
