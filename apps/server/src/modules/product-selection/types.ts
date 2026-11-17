export type ProductSelectionProviderName = 'mock' | 'juliang_baiying' | 'doubao_search';
export type ProductSelectionSource = ProductSelectionProviderName;
export type ProductSelectionCategoryLevel = 'industry' | 'category' | 'subcategory' | 'leaf';

export interface ProductSelectionCategory {
  id: string;
  name: string;
  parentId: string | null;
  level: ProductSelectionCategoryLevel;
  sortOrder: number;
  productCount: number;
  children?: ProductSelectionCategory[];
}

export interface ProductSelectionProduct {
  id: string;
  workspaceId: string;
  title: string;
  categoryPath: string[];
  categoryIds: string[];
  industry: string;
  price: number | null;
  gmv: number | null;
  sales: number | null;
  commissionRate: number | null;
  settlement: number | null;
  conversionRate: number | null;
  growth: number | null;
  roi: number | null;
  score: number | null;
  imageUrl: string | null;
  source: ProductSelectionSource;
  rank: number | null;
  tags: string[];
  metrics: Record<string, number | null>;
  metadata: Record<string, unknown>;
}

export interface ProductSelectionFilters {
  selectionMode?: 'creator' | 'merchant';
  workspaceId: string;
  page: number;
  pageSize: number;
  industry?: string;
  categoryPath?: string[];
  category?: string;
  subcategory?: string;
  leafCategory?: string;
  keyword?: string;
  leaderboard?: string;
  period?: string;
  gmvRange?: string;
  source?: ProductSelectionSource;
}

export interface ProductSelectionPageInfo {
  page: number;
  pageSize: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface ProductSelectionSearchResult {
  items: ProductSelectionProduct[];
  total: number;
  page: number;
  pageSize: number;
  source: ProductSelectionSource;
  fallback: boolean;
  fallbackReason?: string;
  emptyReason?: 'no_data' | 'mode_unavailable' | 'period_unavailable' | 'no_match';
  syncedAt: string;
  pageInfo?: ProductSelectionPageInfo;
}

export interface ProductSelectionProductsResponse extends ProductSelectionSearchResult {
  pageInfo: ProductSelectionPageInfo;
}

export interface ProductSelectionFilterOption {
  /** 展示值与稳定资源 ID 分离，避免前端按 parentId 过滤时丢失层级关系。 */
  id?: string;
  value: string;
  label: string;
  count: number;
  parentId?: string | null;
  level?: ProductSelectionCategoryLevel;
}

export interface ProductSelectionFilterOptions {
  industries: ProductSelectionFilterOption[];
  categories: ProductSelectionFilterOption[];
  subcategories: ProductSelectionFilterOption[];
  leafCategories: ProductSelectionFilterOption[];
  periods: ProductSelectionFilterOption[];
  leaderboards: ProductSelectionFilterOption[];
  gmvRanges: ProductSelectionFilterOption[];
  source: ProductSelectionSource;
  syncedAt: string;
}

export interface ProductSelectionCategoriesResponse {
  items: ProductSelectionCategory[];
  industries: ProductSelectionFilterOption[];
  categories: ProductSelectionFilterOption[];
  subcategories: ProductSelectionFilterOption[];
  leafCategories: ProductSelectionFilterOption[];
  source: ProductSelectionSource;
  syncedAt: string;
}

export interface ProductSelectionSyncResult {
  provider: ProductSelectionSource;
  status: 'completed' | 'not_configured' | 'failed';
  itemCount: number;
  categoryCount: number;
  syncedAt: string | null;
  message: string;
}

export interface ProductSelectionSyncStatus {
  provider: ProductSelectionSource;
  configured: boolean;
  status: 'ready' | 'not_configured' | 'pending';
  itemCount: number;
  categoryCount: number;
  lastSyncedAt: string | null;
  message: string;
}

export interface ProductDataProvider {
  readonly name: ProductSelectionSource;
  getCategories(input: { workspaceId: string; parentId?: string; industry?: string }): Promise<ProductSelectionCategory[]>;
  getFilterOptions(input: { workspaceId: string; industry?: string; categoryPath?: string[] }): Promise<ProductSelectionFilterOptions>;
  searchProducts(input: ProductSelectionFilters): Promise<ProductSelectionSearchResult>;
  syncProducts(input: { workspaceId: string }): Promise<ProductSelectionSyncResult>;
  getSyncStatus(input?: { workspaceId?: string }): ProductSelectionSyncStatus | Promise<ProductSelectionSyncStatus>;
}
