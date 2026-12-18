import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { BuyinCollectionOverview, Product, ProductFilters, ProductSelectionCategories, ProductSelectionFilterOptions, ProductSelectionPage as ProductSelectionPageResult, ProductSelectionSnapshot } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';
import { ProductConfirmBar } from './ProductConfirmBar';
import { ProductFilters as ProductFiltersPanel } from './ProductFilters';
import { ProductGrid } from './ProductGrid';
import { toFilters } from './product-selection-data';
import { logOperation } from '../../services/operation-log';
import { collectLeaderboardProductIds } from './product-selection-bulk';
import { useWorkflowDraft } from '../../app/useWorkflowDraft';
import { defaultProductSelectionDraft } from '../../app/workflow-drafts';
import { BuyinCollectionDialog } from './BuyinCollectionDialog';
import type { BuyinCollectionCategory, BuyinCollectionConfig } from '../../features/workspace/types';
import { SelectionSnapshotReview } from './SelectionSnapshotReview';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { useOptionalAuthSession } from '../../features/auth/auth-session';
import { useGlobalStore } from '../../app/providers/global-store';
import './snapshot-review.css';
import { watchSnapshotArchive } from '../../app/useSnapshotArchiveNotifications';
import { BuyinBrowserLoginPanel } from './BuyinBrowserLoginPanel';
import { BuyinPluginDesktopPanel } from './BuyinPluginDesktopPanel';
import { BuyinVideoArchivePanel } from './BuyinVideoArchivePanel';
import { BuyinCollectionToolbar, BuyinCollectionNotice } from './BuyinCollectionToolbar';

type ProductSelectionListResult = ProductSelectionPageResult | Product[];
type ProductList = (filters: ProductFilters & { page?: number; pageSize?: number }) => Promise<ProductSelectionListResult>;
type ProductSelectionFilterOptionsApi = {
  categories?: () => Promise<ProductSelectionCategories>;
  list?: ProductList;
  filterOptions?: (input?: { industry?: string; categoryPath?: string[] }) => Promise<ProductSelectionFilterOptions>;
};

type BuyinCollectionsApi = {
  status?: () => Promise<BuyinCollectionOverview>;
  start?: (input?: { config?: Partial<BuyinCollectionConfig> }) => Promise<BuyinCollectionOverview['latestRun']>;
  categories?: () => Promise<BuyinCollectionCategory[]>;
  cancel?: (runId: string) => Promise<BuyinCollectionOverview['latestRun']>;
  pause?: (runId: string) => Promise<BuyinCollectionOverview['latestRun']>;
  resume?: (runId: string) => Promise<BuyinCollectionOverview['latestRun']>;
  saveSchedule?: (input: { enabled: boolean; dailyHour?: number; config?: BuyinCollectionOverview['schedule'] extends infer Schedule ? Schedule extends { config: infer Config } ? Config : never : never }) => Promise<NonNullable<BuyinCollectionOverview['schedule']>>;
};

const unavailableProductList: ProductList = async () => {
  throw new Error('商品数据服务未配置');
};

const activeCollectionStatuses = new Set(['queued', 'running', 'importing']);
const pausableCollectionStatuses = new Set(['queued', 'running']);

function collectionStatusLabel(overview: BuyinCollectionOverview | undefined) {
  if (!overview) return null;
  if (!overview.enabled) return '采集器未启用';
  const run = overview.latestRun;
  if (!run) return null;
  if (run.status === 'queued') return '采集任务已排队';
  if (run.status === 'running') return '正在采集商品与视频';
  if (run.status === 'importing') return '正在导入系统';
  if (run.status === 'paused') return '采集已暂停';
  if (run.status === 'cancelled') return '采集任务已结束';
  if (run.status === 'partial') return '数据部分完成';
  if (run.status === 'failed') return '最近采集失败';
  if (run.status === 'succeeded' && run.config.timeRanges.every(period => run.importSummary?.emptyPeriods?.includes(period))) {
    return '当前筛选条件下，该类目确无商品';
  }
  return run.finishedAt ? `数据已更新 ${new Date(run.finishedAt).toLocaleString('zh-CN', { hour12: false })}` : '数据已更新';
}

function collectionProgressLabel(overview: BuyinCollectionOverview | undefined) {
  const run = overview?.latestRun;
  if (!run || run.config.deliveryMode !== 'per-product-v1') return '';
  const skipped = Number(run.importSummary?.skippedCount ?? 0);
  const playable = run.importSummary?.pluginReady;
  const finished = run.status === 'succeeded' || run.status === 'partial';
  const emptyPeriods = finished ? run.config.timeRanges.filter(period => run.importSummary?.emptyPeriods?.includes(period)) : [];
  if (run.status === 'succeeded' && emptyPeriods.length > 0 && emptyPeriods.length === run.config.timeRanges.length) return '';
  const emptyLabel = emptyPeriods.length ? ` · ${emptyPeriods.map(period => period === '3' ? '近7天' : '近30天').join('、')}：当前类目确无商品` : '';
  return `已入库 ${Number(run.importSummary?.committedProducts ?? 0)}${finished ? '' : `/${run.config.productsPerTarget}`} 条商品 · ${Number(run.importSummary?.committedVideos ?? 0)} 条视频资料${typeof playable === 'number' ? ` · ${playable} 条原视频已入库` : ''}${skipped ? ` · 已跳过 ${skipped} 条商品` : ''}${emptyLabel}`;
}

export interface ProductSelectionPageProps {
  snapshotId?:string;
  searchKeyword?: string;
  selectedProductIds: string[];
  listProducts?: ProductList;
  buyinCollections?: BuyinCollectionsApi;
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
 * 按 ID 合并选项，保留其他分支，确保清空或切换上级后仍能选择完整类目。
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

  const mergeOptions = (current: ProductSelectionCategories['categories'], incoming: ProductSelectionCategories['categories']) =>
    [...new Map([...current, ...incoming].map((item) => [item.id, item])).values()];

  return {
    ...previous,
    industries: mergeOptions(previous.industries, next.industries),
    categories: mergeOptions(previous.categories, next.categories),
    subcategories: mergeOptions(previous.subcategories, next.subcategories),
    leafCategories: mergeOptions(previous.leafCategories, next.leafCategories),
    source: next.source || previous.source,
    syncedAt: next.syncedAt ?? previous.syncedAt,
  };
}

export function ProductSelectionPage({ snapshotId, searchKeyword, selectedProductIds, listProducts, buyinCollections: injectedBuyinCollections, onSelectedProductIdsChange, onApplySnapshot, onConfirm }: ProductSelectionPageProps) {
  const platformState=useOptionalPlatformState(),auth=useOptionalAuthSession();
  const workspaceId=useGlobalStore(store=>store.currentWorkspace?.id);
  const scope=JSON.stringify([auth?.session?.id,auth?.session?.workspaceId,workspaceId]);
  const live=useRef(true),activeScope=useRef(scope);activeScope.current=scope;
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const [review,setReview]=useState<{id:string;scope:string;watch:boolean;ready:number}|null>(snapshotId?{id:snapshotId,scope,watch:false,ready:0}:null);
  const [draft, updateDraft] = useWorkflowDraft('productSelection', defaultProductSelectionDraft);
  const { selectionMode, industry, category, subcategory, leafCategory, keyword, period, leaderboard, priceRange, page } = draft;
  const setIndustry = (industry: string) => updateDraft({ industry, page: 1 });
  const setCategory = (category: string) => updateDraft({ category, page: 1 });
  const setSubcategory = (subcategory: string) => updateDraft({ subcategory, page: 1 });
  const setLeafCategory = (leafCategory: string) => updateDraft({ leafCategory, page: 1 });
  const setKeyword = (keyword: string) => updateDraft({ keyword, page: 1 });
  const setPeriod = (period: string) => updateDraft({ period, page: 1 });
  const setLeaderboard = (leaderboard: string) => updateDraft({ leaderboard, page: 1 });
  const setPriceRange = (priceRange: string) => updateDraft({ priceRange, page: 1 });
  const setPage = (page: number) => updateDraft({ page });
  useEffect(() => {
    if (searchKeyword !== undefined) updateDraft({ ...defaultProductSelectionDraft, keyword: searchKeyword, page: 1 });
  }, [searchKeyword]);
  const changeSelectionMode = (mode: 'creator' | 'merchant') => {
    updateDraft({ selectionMode: mode, page: 1 });
    logOperation('product.selection.mode', mode);
  };
  const [categories, setCategories] = useState<ProductSelectionCategories>();
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [categoriesError, setCategoriesError] = useFailureState('选品操作', true);
  const [categoriesReloadKey, setCategoriesReloadKey] = useState(0);
  const [productsReloadKey, setProductsReloadKey] = useState(0);
  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [fallback, setFallback] = useState(false);
  const [fallbackReason, setFallbackReason] = useState('');
  const [emptyReason, setEmptyReason] = useState<ProductSelectionPageResult['emptyReason']>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useFailureState('选品操作', true);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [snapshotSaved, setSnapshotSaved] = useState(false);
  const [snapshots, setSnapshots] = useState<ProductSelectionSnapshot[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsError, setSnapshotsError] = useFailureState('选品操作', true);
  useEffect(()=>{
    setSnapshots([]);setSnapshotsError('');setSnapshotsLoading(false);
    setSavingSnapshot(false);setSnapshotSaved(false);
    setReview(snapshotId?{id:snapshotId,scope,watch:false,ready:0}:null);
  },[scope,snapshotId]);
  const [selectAllLoading, setSelectAllLoading] = useState(false);
  const [selectAllError, setSelectAllError] = useFailureState('选品操作', true);
  const [selectedAllScope, setSelectedAllScope] = useState<{ key: string; productIds: string[] } | null>(null);
  const [collectionOverview, setCollectionOverview] = useState<BuyinCollectionOverview>();
  const [collectionLoading, setCollectionLoading] = useState(false);
  const [collectionError, setCollectionError] = useFailureState('选品操作', true);
  const [collectionReloadKey, setCollectionReloadKey] = useState(0);
  const [collectionDialogOpen, setCollectionDialogOpen] = useState(false);
  const [historyScope, setHistoryScope] = useState<string | null>(null);
  const historyPanelId = useId();
  const canManageHistory = auth?.status === 'authenticated' && auth.session?.role === 'platform_admin' && 'buyinVideoArchive' in apiClient;
  const historyOpen = canManageHistory && historyScope === scope;
  const productSelectionApi = (apiClient as typeof apiClient & { productSelection?: ProductSelectionFilterOptionsApi }).productSelection;
  const resolvedListProducts = listProducts ?? productSelectionApi?.list ?? unavailableProductList;
  const canViewCollectionState = (auth?.status === 'authenticated' && auth.session?.role === 'platform_admin') || (!auth && Boolean(injectedBuyinCollections));
  const buyinCollections = canViewCollectionState
    ? injectedBuyinCollections ?? (apiClient as typeof apiClient & { buyinCollections?: BuyinCollectionsApi }).buyinCollections
    : undefined;
  const collectionStatus = buyinCollections?.status;
  const collectionStart = buyinCollections?.start;
  const collectionPause = buyinCollections?.pause;
  const collectionResume = buyinCollections?.resume;
  const collectionSaveSchedule = buyinCollections?.saveSchedule;
  const selectAllRequestId = useRef(0);
  const appliedCollectionRunId = useRef<string | undefined>(undefined);
  const filters = useMemo(() => ({ ...toFilters(industry, category, keyword, period, subcategory, leafCategory, leaderboard, priceRange), selectionMode }), [industry, category, keyword, period, subcategory, leafCategory, leaderboard, priceRange, selectionMode]);
  const selectionScopeKey = useMemo(() => JSON.stringify(filters), [filters]);
  useEffect(() => {
    if (canViewCollectionState) return;
    setCollectionOverview(undefined);
    setCollectionError('');
    setCollectionDialogOpen(false);
    setHistoryScope(null);
  }, [canViewCollectionState, setCollectionError]);
  useEffect(() => {
    if (typeof collectionStatus !== 'function') return;
    let active = true;
    const load = () => collectionStatus()
      .then((result) => { if (active) { setCollectionOverview(result); setCollectionError(''); } })
      .catch(() => { if (active) setCollectionError('采集状态加载失败。'); });
    void load();
    const timer = window.setInterval(() => { void load(); }, activeCollectionStatuses.has(collectionOverview?.latestRun?.status ?? '') ? 3_000 : 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [collectionReloadKey, collectionOverview?.latestRun?.status, collectionStatus]);

  useEffect(() => {
    const run = collectionOverview?.latestRun;
    if (!run) return;
    const key = run.id + ':' + String(run.importSummary?.committedProducts ?? run.status);
    if ((!Number(run.importSummary?.committedProducts) && !['succeeded', 'partial'].includes(run.status)) || appliedCollectionRunId.current === key) return;
    appliedCollectionRunId.current = key;
    setCategoriesReloadKey((value) => value + 1);
    setProductsReloadKey((value) => value + 1);
  }, [collectionOverview?.latestRun]);

  useEffect(() => {
    let active = true;
    setCategoriesLoading(true);
    setCategoriesError('');
    if (typeof productSelectionApi?.categories !== 'function') {
      setCategoriesError('类目服务未配置。');
      setCategoriesLoading(false);
      return () => { active = false; };
    }
    productSelectionApi.categories()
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
  }, [categoriesReloadKey, productSelectionApi]);

  useEffect(() => {
    const filterOptionsApi = productSelectionApi;
    if (typeof filterOptionsApi?.filterOptions !== 'function') return;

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
  }, [industry, category, subcategory, leafCategory, productSelectionApi]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    resolvedListProducts({ ...filters, page, pageSize: PAGE_SIZE })
      .then((result) => {
        if (!active) return;
        const normalized = Array.isArray(result) ? emptyPage(result, page) : result;
        setProducts(normalized.items);
        setEmptyReason(normalized.emptyReason);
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
      .finally(() => {
        if (!active) return;
        setLoading(false);
      });
    return () => { active = false; };
  }, [filters, resolvedListProducts, page, productsReloadKey]);

  // Changing filters/reloading/unmounting invalidates any in-flight bulk request.
  useEffect(() => {
    setSelectedAllScope(null);
    setSelectAllLoading(false);
    setSelectAllError('');
    return () => { selectAllRequestId.current += 1; };
  }, [selectionScopeKey, resolvedListProducts, productsReloadKey]);

  const changeSelection = (ids: string[]) => {
    selectAllRequestId.current += 1;
    setSelectAllLoading(false);
    setSelectAllError('');
    setSnapshotSaved(false);
    onSelectedProductIdsChange(ids);
  };
  const toggleProduct = (id: string) => {
    changeSelection(selectedProductIds.includes(id)
      ? selectedProductIds.filter((selectedId) => selectedId !== id)
      : [...selectedProductIds, id]);
  };
  const selectedIdSet = useMemo(() => new Set(selectedProductIds), [selectedProductIds]);
  const allSelectedForCurrentLeaderboard = Boolean(
    selectedAllScope?.key === selectionScopeKey &&
    selectedAllScope.productIds.length > 0 &&
    selectedAllScope.productIds.every((id) => selectedIdSet.has(id)),
  );
  const selectAllCurrentLeaderboard = async () => {
    if (selectAllLoading || loading) return;

    if (allSelectedForCurrentLeaderboard && selectedAllScope) {
      const currentLeaderboardIds = new Set(selectedAllScope.productIds);
      changeSelection(selectedProductIds.filter((id) => !currentLeaderboardIds.has(id)));
      logOperation('product.clear.all', currentLeaderboardIds.size + ' products');
      return;
    }

    const requestId = ++selectAllRequestId.current;
    const isCurrent = () => requestId === selectAllRequestId.current;
    setSelectAllLoading(true);
    setSelectAllError('');
    try {
      const allIds = await collectLeaderboardProductIds(resolvedListProducts, filters, PAGE_SIZE, isCurrent);
      if (!isCurrent() || !allIds) return;
      if (!allIds.length) {
        setSelectAllError('当前榜单暂无可选择的商品。');
        return;
      }
      // Keep selections from other filter scopes; cancel-all only removes this scope.
      onSelectedProductIdsChange([...new Set([...selectedProductIds, ...allIds])]);
      setSelectedAllScope({ key: selectionScopeKey, productIds: allIds });
      setSnapshotSaved(false);
      logOperation('product.select.all', allIds.length + ' products');
    } catch (reason) {
      if (isCurrent()) {
        setSelectAllError(reason instanceof Error && reason.message ? '全选当前榜单失败：' + reason.message : '全选当前榜单失败，请稍后重试。');
      }
    } finally {
      if (isCurrent()) setSelectAllLoading(false);
    }
  };
  const clearSelection = () => { changeSelection([]); logOperation('product.clear'); };
  const saveSnapshot = async () => {
    if (!selectedProductIds.length || savingSnapshot) return;
    setSavingSnapshot(true);
    setSnapshotSaved(false);
    try {
      const saved = await apiClient.selectionSnapshots.create({ name: `选品快照 ${new Date().toLocaleString('zh-CN', { hour12: false })}`, productIds: selectedProductIds, filters: { ...filters }, sourcePeriod: period });
      if (!live.current || activeScope.current!==scope) return;
      if (saved.id && saved.resourceCenter) {
        const globallyWatched=saved.resourceCenter.pending>0 && watchSnapshotArchive({id:saved.id,scope,ready:saved.resourceCenter.ready});
        setReview({id:saved.id,scope,watch:!globallyWatched,ready:saved.resourceCenter.ready});
        const receipt=saved.resourceCenter;
        const parts=[receipt.ready ? receipt.ready+' 张图片已保存到资源中心' : '',receipt.pending ? receipt.pending+' 张图片正在归档到资源中心' : '',receipt.missing ? receipt.missing+' 个商品无有效主图' : ''].filter(Boolean);
        platformState?.notify('快照已保存，'+(parts.join('，')||'暂无可归档图片'),{duration:3500});
      }
      setSnapshotSaved(true);
      await loadSnapshots();
      logOperation('product.snapshot.save', `count=${selectedProductIds.length}`);
    } catch { if(live.current && activeScope.current===scope)setError('选品快照保存失败，请稍后重试。'); }
    finally { if(live.current && activeScope.current===scope)setSavingSnapshot(false); }
  };
  const loadSnapshots = async () => {
    setSnapshotsLoading(true);
    setSnapshotsError('');
    try { const items=(await apiClient.selectionSnapshots.list()).slice(0,5);if(live.current && activeScope.current===scope)setSnapshots(items); }
    catch { if(live.current && activeScope.current===scope)setSnapshotsError('选品快照暂时无法加载，请稍后重试。'); }
    finally { if(live.current && activeScope.current===scope)setSnapshotsLoading(false); }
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
  const collectionActive = activeCollectionStatuses.has(collectionOverview?.latestRun?.status ?? '');
  const collectionPaused = collectionOverview?.latestRun?.status === 'paused';
  const collectionLabel = canViewCollectionState ? collectionStatusLabel(collectionOverview) : null;
  const collectionPausable = pausableCollectionStatuses.has(collectionOverview?.latestRun?.status ?? '');
  const collectionBlocked = collectionActive || collectionPaused;
  const startCollection = async () => {
    const run = collectionOverview?.latestRun;
    const resumePausedRun = collectionPaused && run && run.config.deliveryMode === 'per-product-v1' && typeof collectionResume === 'function';
    if (!resumePausedRun) {
      if (!collectionBlocked && collectionOverview?.canManage) { setCollectionError(''); setCollectionDialogOpen(true); }
      return;
    }
    if (collectionActive || collectionLoading || !collectionOverview?.enabled || !collectionOverview.canManage || (!resumePausedRun && typeof collectionStart !== 'function')) return;
    setCollectionLoading(true);
    setCollectionError('');
    try {
      const nextRun = await collectionResume!(run.id);
      if (!nextRun) throw new Error(collectionPaused ? '采集任务恢复失败。' : '采集任务创建失败。');
      setCollectionOverview((current) => current ? { ...current, latestRun: nextRun } : current);
      setCollectionReloadKey((value) => value + 1);
      logOperation(collectionPaused ? 'buyin.collection.resume' : 'buyin.collection.start', nextRun.id);
    } catch (reason) {
      setCollectionError(reason instanceof Error ? reason.message : collectionPaused ? '采集任务恢复失败。' : '采集任务创建失败。');
    } finally {
      setCollectionLoading(false);
    }
  };
  const pauseCollection = async () => {
    const run = collectionOverview?.latestRun;
    if (!run || !collectionPausable || collectionLoading || typeof collectionPause !== 'function') return;
    setCollectionLoading(true);
    setCollectionError('');
    try {
      const pausedRun = await collectionPause(run.id);
      if (!pausedRun) throw new Error('暂停采集失败。');
      setCollectionOverview((current) => current ? { ...current, latestRun: pausedRun } : current);
      setCollectionReloadKey((value) => value + 1);
      logOperation('buyin.collection.pause', pausedRun.id);
    } catch (reason) {
      setCollectionError(reason instanceof Error ? reason.message : '暂停采集失败。');
    } finally {
      setCollectionLoading(false);
    }
  };
  const toggleDailyCollection = async () => {
    if (collectionLoading || !collectionOverview?.enabled || !collectionOverview.canManage || typeof collectionSaveSchedule !== 'function') return;
    setCollectionLoading(true);
    setCollectionError('');
    try {
      const schedule = await collectionSaveSchedule({
        enabled: !collectionOverview.schedule?.enabled,
        dailyHour: collectionOverview.schedule?.dailyHour ?? 7,
        config: collectionOverview.schedule?.config.deliveryMode === 'per-product-v1' ? collectionOverview.schedule.config : collectionOverview.latestRun?.config,
      });
      setCollectionOverview((current) => current ? { ...current, schedule } : current);
      logOperation('buyin.collection.schedule', schedule.enabled ? 'enabled' : 'disabled');
    } catch (reason) {
      setCollectionError(reason instanceof Error ? reason.message : '每日采集设置失败。');
    } finally {
      setCollectionLoading(false);
    }
  };

  const submitCollection = async (category: BuyinCollectionCategory) => {
    if (!collectionOverview?.canManage || !collectionStart || collectionLoading || collectionBlocked) return;
    setCollectionLoading(true);
    setCollectionError('');
    try {
      const nextRun = await collectionStart({ config: { industries: category.industryId, subcategories: category.id } });
      if (!nextRun) throw new Error('采集任务创建失败');
      setCollectionOverview((current) => current ? { ...current, latestRun: nextRun } : current);
      setCollectionDialogOpen(false);
      setCollectionReloadKey((value) => value + 1);
    } catch (reason) { setCollectionError(reason instanceof Error ? reason.message : '采集任务创建失败'); }
    finally { setCollectionLoading(false); }
  };
  const endCollection = async () => {
    const run = collectionOverview?.latestRun;
    if (!collectionOverview?.canManage || !run || !collectionPaused || !buyinCollections?.cancel || collectionLoading) return;
    if (!window.confirm('结束此暂停任务？已入库的数据和本地断点会保留。')) return;
    setCollectionLoading(true);
    try {
      const ended = await buyinCollections.cancel(run.id);
      if (!ended) throw new Error('结束任务失败');
      setCollectionOverview((current) => current ? { ...current, latestRun: ended } : current);
      setCollectionError('');
      setCollectionReloadKey((value) => value + 1);
    } catch { setCollectionError('结束任务失败'); }
    finally { setCollectionLoading(false); }
  };

  return <div className="product-selection-page">
    {canViewCollectionState && collectionDialogOpen && collectionOverview?.canManage && <BuyinCollectionDialog loadCategories={buyinCollections?.categories} busy={collectionLoading} error={collectionError} onClose={() => setCollectionDialogOpen(false)} onSubmit={submitCollection} />}
    <div className="buyin-view-toolbar"><div><div className="product-selection-title-row"><div className="product-selection-mode-switch" role="group" aria-label="选品模式">
      <button type="button" className={`product-selection-mode-button${selectionMode === 'creator' ? ' active' : ''}`} aria-pressed={selectionMode === 'creator'} data-testid="product.mode.creator" onClick={() => changeSelectionMode('creator')}>达人</button>
      <button type="button" className={`product-selection-mode-button${selectionMode === 'merchant' ? ' active' : ''}`} aria-pressed={selectionMode === 'merchant'} data-testid="product.mode.merchant" onClick={() => changeSelectionMode('merchant')}>商家</button>
    </div></div></div>
    </div>
    {canViewCollectionState && <BuyinCollectionToolbar status={collectionLabel} tone={collectionOverview?.latestRun?.status === 'failed' ? 'red' : collectionOverview?.latestRun?.status === 'partial' || collectionPaused ? 'yellow' : 'green'} progress={collectionOverview?.enabled && collectionOverview.canManage ? collectionProgressLabel(collectionOverview) : undefined}>
      {canManageHistory && <button type="button" className="btn ghost" aria-expanded={historyOpen} aria-controls={historyPanelId}
        onClick={() => setHistoryScope(historyOpen ? null : scope)}>历史视频补录<ChevronDown size={15} aria-hidden="true" /></button>}
      <BuyinBrowserLoginPanel key={`browser-${scope}`} role={auth?.status === 'authenticated' ? auth.session?.role : null} />
      <BuyinPluginDesktopPanel key={`plugin-desktop-${scope}`} role={auth?.status === 'authenticated' ? auth.session?.role : null} collectionActive={collectionActive} />
      {canViewCollectionState && collectionOverview?.enabled && collectionOverview.canManage && <><button type="button" className="btn outline" onClick={toggleDailyCollection} disabled={collectionLoading || collectionBlocked || (!collectionOverview.schedule?.enabled && collectionOverview.latestRun?.config.deliveryMode !== 'per-product-v1' && collectionOverview.schedule?.config.deliveryMode !== 'per-product-v1')} data-testid="buyin.collection.schedule">{collectionOverview.schedule?.enabled ? '关闭每日采集' : '开启每日采集'}</button><button type="button" className="btn outline" onClick={pauseCollection} disabled={collectionLoading || !collectionPausable} data-testid="buyin.collection.pause">{collectionPaused ? '已暂停' : '暂停采集'}</button>{collectionPaused && <button type="button" className="btn outline" disabled={collectionLoading} onClick={endCollection}>结束任务</button>}<button type="button" className="btn primary" onClick={startCollection} disabled={collectionLoading || collectionActive || (collectionPaused && collectionOverview.latestRun?.config.deliveryMode !== 'per-product-v1')} data-testid="buyin.collection.start">{collectionActive ? '采集中' : collectionPaused ? '继续采集' : '立即采集'}</button></>}
    </BuyinCollectionToolbar>}
    {canViewCollectionState && collectionError && <BuyinCollectionNotice title="采集操作未完成" message={collectionError} />}
    {canViewCollectionState && !collectionError && collectionOverview?.latestRun &&
      (collectionOverview.latestRun.errorMessage || !!collectionOverview.latestRun.importSummary?.pluginDiagnostics?.length) &&
      ['paused', 'failed', 'partial'].includes(collectionOverview.latestRun.status) && <BuyinCollectionNotice
        key={collectionOverview.latestRun.id}
        title={collectionPaused ? '采集已暂停，请查看错误详情后继续' : collectionOverview.latestRun.status === 'partial' ? '部分采集结果未完成' : '最近一次采集未完成'}
        message={collectionOverview.latestRun.errorMessage} diagnostics={collectionOverview.latestRun.importSummary?.pluginDiagnostics} />}
    {canManageHistory && <div id={historyPanelId} hidden={!historyOpen}>
      {historyOpen && <BuyinVideoArchivePanel key={`archive-${scope}`} role={auth.session?.role} />}
    </div>}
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
    <ProductGrid emptyMessage={emptyReason === 'mode_unavailable' ? `当前可见商品库尚无${selectionMode === 'merchant' ? '商家' : '达人'}选品数据，请切换选品模式或联系管理员采集/导入。`
      : emptyReason === 'period_unavailable' ? `当前可见商品库尚无${period}数据，请切换时间窗口或补充该周期采集。`
      : emptyReason === 'no_data' ? '当前可见商品库尚未采集或导入商品，请联系管理员补充数据。'
      : emptyReason === 'no_match' ? `当前${selectionMode === 'merchant' ? '商家' : '达人'}选品 · ${period}没有匹配商品，请清除关键词、类目或 GMV 条件。` : undefined} products={products} selectionMode={selectionMode} selectedProductIds={selectedProductIds} period={period} leaderboard={leaderboard} loading={loading} error={error} fallback={fallback} fallbackReason={fallbackReason} total={total} page={page} totalPages={totalPages} onPageChange={setPage} onToggleProduct={toggleProduct} />
    <OperationProgress active={savingSnapshot || snapshotsLoading || selectAllLoading} title={savingSnapshot ? '正在保存选品快照' : snapshotsLoading ? '正在加载选品快照' : '正在读取当前榜单全部商品'} />
    <section className="snapshot-panel"><div className="inline-actions"><strong>选品快照</strong><button type="button" className="btn outline" onClick={loadSnapshots} disabled={snapshotsLoading}>{snapshots.length ? '刷新优选快照' : '加载优选快照'}</button></div>{snapshotsError && <div className="empty error" role="alert">{snapshotsError}</div>}{snapshots.length > 0 && <div className="tag-list">{snapshots.map((snapshot) => <button key={snapshot.id} type="button" className="tag" onClick={() => {changeSelection(snapshot.productIds);setReview({id:snapshot.id,scope,watch:false,ready:0});}}>{snapshot.name ?? snapshot.createdAt} · {snapshot.productIds.length} 个商品</button>)}{onApplySnapshot && snapshots.map((snapshot) => <button key={`apply-${snapshot.id}`} type="button" className="tag primary" onClick={() => onApplySnapshot(snapshot.productIds)} data-testid={`product.snapshot.apply.${snapshot.id}`}>进入素材推荐 · {snapshot.productIds.length} 个商品</button>)}</div>}</section>
    {selectAllError && <div className="empty error" role="alert">{selectAllError}</div>}
    {review && review.scope===scope && <SelectionSnapshotReview key={scope+review.id} id={review.id} scope={scope} initialReady={review.ready} watch={review.watch} onSelect={changeSelection} onApply={onApplySnapshot}/>}
    <ProductConfirmBar selectedCount={selectedProductIds.length} saving={savingSnapshot} snapshotSaved={snapshotSaved} allSelected={allSelectedForCurrentLeaderboard} selectAllLoading={selectAllLoading} selectAllDisabled={loading || Boolean(error) || total === 0} onSelectAll={selectAllCurrentLeaderboard} onClearSelection={clearSelection} onSaveSnapshot={saveSnapshot} onConfirm={onConfirm} />
  </div>;
}
