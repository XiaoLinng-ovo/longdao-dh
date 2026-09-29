import { useEffect, useMemo, useState } from 'react';
import type { Product, ProductFilters, ProductSelectionCategories, ProductSelectionFilterOptions, ProductSelectionPage as ProductSelectionPageResult, ProductSelectionSnapshot } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';
import { ProductConfirmBar } from './ProductConfirmBar';
import { ProductFilters as ProductFiltersPanel } from './ProductFilters';
import { ProductGrid } from './ProductGrid';
import { ProductStartCard } from './ProductStartCard';
import { toFilters } from './product-selection-data';
import { logOperation } from '../../services/operation-log';
import { useOptionalPlatformState } from '../../app/usePlatformState';

type ProductSelectionListResult = ProductSelectionPageResult | Product[];
type ProductList = (filters: ProductFilters & { page?: number; pageSize?: number }) => Promise<ProductSelectionListResult>;
type ProductSelectionFilterOptionsApi = {
  filterOptions?: (input?: { industry?: string; categoryPath?: string[] }) => Promise<ProductSelectionFilterOptions>;
};

export interface ProductSelectionPageProps {
  selectedProductIds: string[];
  listProducts?: ProductList;
  onSelectedProductIdsChange(ids: string[]): void;
  onApplySnapshot?(ids: string[]): void;
  onConfirm(): void;
}

const PAGE_SIZE = 20;
const emptyPage = (items: Product[], page: number): ProductSelectionPageResult => {
  const total = items.length;
  const totalPages = total ? Math.ceil(total / PAGE_SIZE) : 0;
  return {
    items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    total,
    page,
    pageSize: PAGE_SIZE,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
    source: 'legacy',
  };
};

/**
 * filter-options 是按当前筛选范围返回的增量数据，部分真实数据源只会返回
 * 有结果的层级，不能把空数组直接覆盖完整 categories 类目树。
 * 这里按层级合并：有数据时使用最新范围结果，没有数据时保留上一次可用结果。
 */
function mergeCategoryOptions(
  previous: ProductSelectionCategories | undefined,
  next: ProductSelectionFilterOptions,
): ProductSelectionCategories {
  if (!previous) {
    return {
      industries: next.industries,
      categories: next.categories,
      subcategories: next.subcategories,
      leafCategories: next.leafCategories,
      source: next.source,
      syncedAt: next.syncedAt,
    };
  }

  return {
    ...previous,
    // 行业列表是顶层导航，必须保持初始完整列表；筛选接口可能只返回当前行业.
    industries: previous.industries.length ? previous.industries : next.industries,
    categories: next.categories.length ? next.categories : previous.categories,
    subcategories: next.subcategories.length ? next.subcategories : previous.subcategories,
    leafCategories: next.leafCategories.length ? next.leafCategories : previous.leafCategories,
    source: next.source || previous.source,
    syncedAt: next.syncedAt ?? previous.syncedAt,
  };
}

export function ProductSelectionPage({ selectedProductIds, listProducts = apiClient.productSelection.list, onSelectedProductIdsChange, onApplySnapshot, onConfirm }: ProductSelectionPageProps) {
  const [started, setStarted] = useState(true);
  const [selectionMode, setSelectionMode] = useState<'creator' | 'merchant'>('creator');
  const changeSelectionMode = (mode: 'creator' | 'merchant') => {
    setSelectionMode(mode);
    logOperation('product.selection.mode', mode);
  };
  const [industry, setIndustry] = useState('全部行业');
  const [category, setCategory] = useState('全部一级类目');
  const [subcategory, setSubcategory] = useState('全部二级类目');
  const [leafCategory, setLeafCategory] = useState('全部三级类目');
  const [keyword, setKeyword] = useState('');
  const [period, setPeriod] = useState('近7天');
  const [leaderboard, setLeaderboard] = useState('rank');
  const [priceRange, setPriceRange] = useState('全部GMV');
  const [categories, setCategories] = useState<ProductSelectionCategories>();
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [categoriesError, setCategoriesError] = useState('');
  const [categoriesReloadKey, setCategoriesReloadKey] = useState(0);
  const [productsReloadKey, setProductsReloadKey] = useState(0);
  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [fallback, setFallback] = useState(false);
  const [fallbackReason, setFallbackReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [snapshotSaved, setSnapshotSaved] = useState(false);
  const [snapshots, setSnapshots] = useState<ProductSelectionSnapshot[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState('');
  const filters = useMemo(() => toFilters(industry, category, keyword, period, subcategory, leafCategory, leaderboard, priceRange), [industry, category, keyword, period, subcategory, leafCategory, leaderboard, priceRange]);
  const platformState = useOptionalPlatformState();
  const startAction = platformState?.startAction ?? (() => undefined);
  const updateAction = platformState?.updateAction ?? (() => undefined);
  const finishAction = platformState?.finishAction ?? (() => undefined);

  useEffect(() => {
    let active = true;
    setCategoriesLoading(true);
    setCategoriesError('');
    apiClient.productSelection.categories()
      .then((result) => {
        if (!active) return;
        setCategories(result);
      })
      .catch(() => {
        if (!active) return;
        setCategoriesError('类目加载失败，请检查服务后重试。');
      })
      .finally(() => { if (active) setCategoriesLoading(false); });
    return () => { active = false; };
  }, [categoriesReloadKey]);

  useEffect(() => {
    const filterOptionsApi = apiClient.productSelection as typeof apiClient.productSelection & ProductSelectionFilterOptionsApi;
    if (typeof filterOptionsApi.filterOptions !== 'function') return;

    // 初始状态使用完整类目树。若在“全部行业/全部类目”状态也请求
    // filter-options，某些旧数据源会返回空数组，导致完整类目被竞态结果覆盖。
    // 只有用户实际选中行业或下级类目后，才请求有范围的筛选选项。
    const hasCategorySelection = [industry, category, subcategory, leafCategory]
      .some((value) => value && !value.startsWith('全部'));
    if (!hasCategorySelection) return;

    let active = true;
    filterOptionsApi.filterOptions({
      industry,
      categoryPath: [industry, category, subcategory, leafCategory],
    })
      .then((result) => {
        if (!active) return;
        // 真实数据源可能只返回部分层级；按层级合并，禁止空数组覆盖完整类目树。
        const hasAnyCategory = result.industries.length + result.categories.length + result.subcategories.length + result.leafCategories.length > 0;
        if (hasAnyCategory) {
          setCategories((previous) => mergeCategoryOptions(previous, result));
        }
      })
      .catch(() => {
        // filter-options 不可用时继续使用 categories 兼容结果，不伪造本地类目。
      });
    return () => { active = false; };
  }, [industry, category, subcategory, leafCategory]);

  useEffect(() => {
    setPage(1);
  }, [industry, category, subcategory, leafCategory, keyword, period, leaderboard, priceRange]);

  useEffect(() => {
    if (!started) return;
    let active = true;
    setLoading(true);
    setError('');
    listProducts({ ...filters, page, pageSize: PAGE_SIZE })
      .then((result) => {
        if (!active) return;
        const normalized = Array.isArray(result) ? emptyPage(result, page) : result;
        setProducts(normalized.items);
        setTotal(normalized.total);
        setTotalPages(normalized.totalPages);
        setFallback(Boolean(normalized.fallback));
        setFallbackReason(normalized.fallbackReason ?? '当前精确条件暂无数据，已展示同类推荐');
      })
      .catch((reason) => {
        if (!active) return;
        // 真实数据源未配置时必须明确告知，禁止伪装成“暂无数据”。
        setError(reason instanceof Error && reason.message ? `商品数据暂时无法加载：${reason.message}` : '商品数据暂时无法加载，请稍后重试。');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [filters, listProducts, page, started, productsReloadKey]);

  const toggleProduct = (id: string) => {
    onSelectedProductIdsChange(selectedProductIds.includes(id)
      ? selectedProductIds.filter((selectedId) => selectedId !== id)
      : [...selectedProductIds, id]);
  };
  const clearSelection = () => { onSelectedProductIdsChange([]); setSnapshotSaved(false); logOperation('product.clear'); };
  const saveSnapshot = async () => {
    if (!selectedProductIds.length || savingSnapshot) return;
    setSavingSnapshot(true);
    setSnapshotSaved(false);
    try {
      await apiClient.selectionSnapshots.create({ name: `选品快照 ${new Date().toLocaleString('zh-CN', { hour12: false })}`, productIds: selectedProductIds, filters: { ...filters }, sourcePeriod: period });
      setSnapshotSaved(true);
      await loadSnapshots();
      logOperation('product.snapshot.save', `count=${selectedProductIds.length}`);
    } catch { setError('选品快照保存失败，请稍后重试。'); } finally { setSavingSnapshot(false); }
  };
  const loadSnapshots = async () => {
    setSnapshotsLoading(true);
    setSnapshotsError('');
    try { setSnapshots((await apiClient.selectionSnapshots.list()).slice(0, 5)); }
    catch { setSnapshotsError('选品快照暂时无法加载，请稍后重试。'); }
    finally { setSnapshotsLoading(false); }
  };
  const resetCategory = () => {
    setIndustry('全部行业');
    setCategory('全部一级类目');
    setSubcategory('全部二级类目');
    setLeafCategory('全部三级类目');
  };
  const selectIndustry = (value: string) => {
    setIndustry(value);
    setCategory('全部一级类目');
    setSubcategory('全部二级类目');
    setLeafCategory('全部三级类目');
    logOperation('product.filter.industry', value);
  };
  const selectCategory = (value: string) => {
    setCategory(value);
    setSubcategory('全部二级类目');
    setLeafCategory('全部三级类目');
    logOperation('product.filter.category', value);
  };

  return <div className="product-selection-page">
    <div className="page-header"><div><span className="eyebrow">数据选品</span><div className="product-selection-title-row"><h2>从高潜商品开始</h2><div className="product-selection-mode-switch" role="group" aria-label="选品模式">
      <button type="button" className={`product-selection-mode-button${selectionMode === 'creator' ? ' active' : ''}`} aria-pressed={selectionMode === 'creator'} data-testid="product.mode.creator" onClick={() => changeSelectionMode('creator')}>达人</button>
      <button type="button" className={`product-selection-mode-button${selectionMode === 'merchant' ? ' active' : ''}`} aria-pressed={selectionMode === 'merchant'} data-testid="product.mode.merchant" onClick={() => changeSelectionMode('merchant')}>商家</button>
    </div></div><p>多级类目、统计周期和榜单类型组合筛选，快速锁定值得投入的商品</p></div><div className="inline-actions"><span className="status green">数据已更新</span><button className="btn outline" onClick={clearSelection}>清空选择</button></div></div>
    <ProductFiltersPanel
      industry={industry} category={category} subcategory={subcategory} leafCategory={leafCategory} categories={categories}
      categoriesLoading={categoriesLoading} categoriesError={categoriesError}
      onRetryCategories={() => setCategoriesReloadKey((current) => current + 1)}
      period={period} leaderboard={leaderboard} priceRange={priceRange} keyword={keyword}
      onIndustryChange={selectIndustry} onCategoryChange={selectCategory}
      onSubcategoryChange={(value) => { setSubcategory(value); setLeafCategory('全部三级类目'); logOperation('product.filter.subcategory', value); }}
      onLeafCategoryChange={(value) => { setLeafCategory(value); logOperation('product.filter.leaf', value); }}
      onPeriodChange={(value) => { setPeriod(value); logOperation('product.filter.period', value); }}
      onLeaderboardChange={(value) => { setLeaderboard(value); logOperation('product.filter.leaderboard', value); }}
      onPriceRangeChange={(value) => { setPriceRange(value); logOperation('product.filter.gmv', value); }}
      onKeywordChange={setKeyword} onClearCategory={() => { resetCategory(); logOperation('product.filter.category.clear'); }}
    />
    <ProductStartCard category={industry} onStart={async () => { startAction('正在开始选品', '正在加载商品池并同步当前筛选条件…'); updateAction(38, '正在读取商品数据…'); setStarted(true); setProductsReloadKey((value) => value + 1); logOperation('product.start'); await new Promise<void>((resolve) => window.setTimeout(resolve, 650)); updateAction(88, '正在整理商品列表…'); finishAction(); }} />
    {started && <>
      <ProductGrid products={products} selectedProductIds={selectedProductIds} period={period} leaderboard={leaderboard} loading={loading} error={error} fallback={fallback} fallbackReason={fallbackReason} total={total} page={page} totalPages={totalPages} onPageChange={setPage} onToggleProduct={toggleProduct} />
      <section className="snapshot-panel"><div className="inline-actions"><strong>选品快照</strong><button type="button" className="btn outline" onClick={loadSnapshots} disabled={snapshotsLoading}>{snapshots.length ? '刷新优选快照' : '加载优选快照'}</button></div>{snapshotsError && <div className="empty error" role="alert">{snapshotsError}</div>}{snapshots.length > 0 && <div className="tag-list">{snapshots.map((snapshot) => <button key={snapshot.id} type="button" className="tag" onClick={() => onSelectedProductIdsChange(snapshot.productIds)}>{snapshot.name ?? snapshot.createdAt} · {snapshot.productIds.length} 个商品</button>)}{onApplySnapshot && snapshots.map((snapshot) => <button key={`apply-${snapshot.id}`} type="button" className="tag primary" onClick={() => onApplySnapshot(snapshot.productIds)} data-testid={`product.snapshot.apply.${snapshot.id}`}>进入素材推荐 · {snapshot.productIds.length} 个商品</button>)}</div>}</section>
      <ProductConfirmBar selectedCount={selectedProductIds.length} saving={savingSnapshot} snapshotSaved={snapshotSaved} onSelectAll={() => onSelectedProductIdsChange([...new Set([...selectedProductIds, ...products.map((product) => product.id)])])} onSaveSnapshot={saveSnapshot} onConfirm={onConfirm} />
    </>}
  </div>;
}
