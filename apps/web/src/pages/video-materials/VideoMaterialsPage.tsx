import { OperationProgress } from '../../components/OperationProgress';
import { advertisingEnabled } from '../../app/module-visibility';
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import type { VideoFilters, VideoListOptions, VideoMaterial } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';
import { ServerApiError } from '../../services/server-api';
import { filterVideosBySelectedProducts, videoMatchesSelectedProducts } from '../../services/product-video-matching';
import { VideoCard } from './VideoCard';
import { VideoFilters as VideoFiltersPanel } from './VideoFilters';
import { VideoPreviewModal } from './VideoPreviewModal';
import { useWorkflowDraft } from '../../app/useWorkflowDraft';
import { defaultVideoMaterialsDraft } from '../../app/workflow-drafts';

type ListVideos = (filters: VideoFilters & VideoListOptions) => Promise<VideoMaterial[]>;
const noProductIds: string[] = [];
const pageSize = 48;

function hasOriginalVideo(video: VideoMaterial): boolean {
  return Boolean(video.sourceUrl?.trim());
}

function keepOriginalVideoMaterials(videos: VideoMaterial[]): VideoMaterial[] {
  return videos.filter(hasOriginalVideo);
}

export interface VideoMaterialsPageProps {
  selectedProductIds: string[];
  selectedVideoIds: string[];
  listVideos?: ListVideos;
  onSelectedVideoIdsChange(ids: string[]): void;
  onConfirm(): void;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  confirmWithoutSelection?: boolean;
  approvedOnly?: boolean;
  initialView?: 'library' | 'selected';
  onUseApprovedForAdflow?(videoIds: string[]): void;
}

export function VideoMaterialsPage({
  selectedProductIds,
  selectedVideoIds,
  listVideos = apiClient.videos.list,
  onSelectedVideoIdsChange,
  onConfirm,
  confirmLabel = '确认视频，开始裂变分析 ↗',
  confirmDisabled = false,
  confirmWithoutSelection = false,
  approvedOnly = false,
  initialView = 'library',
  onUseApprovedForAdflow,
}: VideoMaterialsPageProps) {
  // Product-linked materials can be older than the library's default 30-day window.
  const [draft, updateDraft] = useWorkflowDraft('videoMaterials', {
    ...defaultVideoMaterialsDraft, view: initialView, period: initialView === 'selected' ? '全部周期' : '近30天',
  });
  const { platform, sort, keyword, favoriteOnly, safeOnly, highScoreOnly, period, creatorLevel, duration, favorites, showImportedLibrary, view } = draft;
  const setPlatform = (platform: string) => updateDraft({ platform });
  const setSort = (sort: VideoFilters['sort']) => updateDraft({ sort });
  const setKeyword = (keyword: string) => updateDraft({ keyword });
  const setFavoriteOnly = (favoriteOnly: boolean) => updateDraft({ favoriteOnly });
  const setSafeOnly = (safeOnly: boolean) => updateDraft({ safeOnly });
  const setHighScoreOnly = (highScoreOnly: boolean) => updateDraft({ highScoreOnly });
  const setPeriod = (period: string) => updateDraft({ period });
  const setCreatorLevel = (creatorLevel: string) => updateDraft({ creatorLevel });
  const setDuration = (duration: string) => updateDraft({ duration });
  const [videos, setVideos] = useState<VideoMaterial[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<VideoMaterial | null>(null);
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  // The library is independent of historical selections; the matching view
  // still validates every selected product against the current workspace.
  const matchingSelection = approvedOnly || view === 'selected';
  const changeView = (next: 'library' | 'selected') => {
    if (next === view) return;
    onSelectedVideoIdsChange([]);
    updateDraft({ view: next });
  };
  const scopedProductIds = matchingSelection ? selectedProductIds : noProductIds;
  const hasSelectedProducts = scopedProductIds.length > 0;
  const filters = useMemo<VideoFilters>(() => ({
    keyword,
    platform,
    sort,
    favoriteOnly,
    safeOnly,
    highScoreOnly,
    period,
    creatorLevel,
    duration,
    productIds: scopedProductIds,
  }), [keyword, platform, sort, favoriteOnly, safeOnly, highScoreOnly, period, creatorLevel, duration, scopedProductIds]);

  const usableMaterials = approvedOnly
    ? videos.filter((item) => videoMatchesSelectedProducts(item, selectedProductIds) && item.assetId && item.sourceUrl && item.mediaRendered !== false)
    : [];

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    // Do not leave the previous product's videos visible while the new
    // selection is being loaded.
    setVideos([]);
    setPreview(null);
    const receive = (items: VideoMaterial[]) => {
      if (!active) return;
      // Older backends and imported records must also respect the selection.
      setVideos(filterVideosBySelectedProducts(keepOriginalVideoMaterials(items), scopedProductIds));
    };

    const loadVideos = async () => {
      try {
        const items = await listVideos({ ...filters, signal: controller.signal, onProgress: receive });
        receive(items);
      } catch (reason) {
        if (active) setError(reason instanceof ServerApiError ? reason.message : '视频素材暂时无法加载，请稍后重试。');
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadVideos();
    return () => { active = false; controller.abort(); };
  }, [filters, listVideos, scopedProductIds, reload]);

  useEffect(() => { setPage(1); }, [filters, favorites, showImportedLibrary, safeOnly, highScoreOnly, reload]);

  const visibleVideos = videos.filter((item) => {
    const isImportedLibraryItem = item.downloadStatus === 'link_only' && Boolean(item.sourceUrl);
    const matchesSelectedProduct = !hasSelectedProducts || videoMatchesSelectedProducts(item, scopedProductIds);
    return (!isImportedLibraryItem || showImportedLibrary) &&
      matchesSelectedProduct &&
      (!favoriteOnly || favorites.includes(item.id)) &&
      (!safeOnly || item.copyrightStatus === 'safe') &&
      (!highScoreOnly || (item.score ?? 0) >= 90);
  });
  const totalPages = Math.ceil(visibleVideos.length / pageSize);
  const currentPage = Math.min(page, Math.max(1, totalPages));
  const pageVideos = visibleVideos.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const matchedProductCount = hasSelectedProducts
    ? scopedProductIds.filter((id) => videos.some((video) => videoMatchesSelectedProducts(video, [id]))).length
    : 0;
  const candidateVideoCount = visibleVideos.filter((video) => video.matchBasis === 'exact_title_category').length;
  const unmatchedProductCount = selectedProductIds.length - matchedProductCount;

  const toggleSelected = (id: string) => onSelectedVideoIdsChange(
    selectedVideoIds.includes(id) ? selectedVideoIds.filter((item) => item !== id) : [...selectedVideoIds, id],
  );
  const toggleFavorite = (id: string) => updateDraft({ favorites:
    favorites.includes(id) ? favorites.filter((item) => item !== id) : [...favorites, id],
  });

  return <>
    <div className="page-header">
      <div><span className="eyebrow">短视频素材</span><h2>匹配高转化内容</h2></div>
      <span className="status green" aria-live="polite">{loading ? (videos.length ? `已加载 ${videos.length} 条，继续加载中` : matchingSelection ? '正在核对商品关联' : '正在加载素材库') : error ? `加载未完成，已获取 ${videos.length} 条` : `已加载 ${videos.length} 条${matchingSelection ? '关联素材' : '素材'}`}</span>
      {advertisingEnabled && approvedOnly && usableMaterials.length > 0 ? <button className="btn outline" onClick={() => onUseApprovedForAdflow?.(usableMaterials.map((item) => item.id))}>可用素材去投流 ↗</button> : null}
    </div>
    {!approvedOnly && <div className="section-heading" aria-label="素材查看范围">
      <div className="section-heading__actions">
        <button type="button" className={`btn ${!matchingSelection ? 'primary' : 'outline'} small`} aria-pressed={!matchingSelection} data-testid="video.scope.library" onClick={() => changeView('library')}>全部素材库</button>
        <button type="button" className={`btn ${matchingSelection ? 'primary' : 'outline'} small`} aria-pressed={matchingSelection} disabled={!selectedProductIds.length} data-testid="video.scope.selected" onClick={() => changeView('selected')}>按已选商品匹配</button>
      </div>
    </div>}
    <VideoFiltersPanel platform={platform} sort={sort} period={period} creatorLevel={creatorLevel} duration={duration} keyword={keyword} favoriteOnly={favoriteOnly} safeOnly={safeOnly} highScoreOnly={highScoreOnly} onPlatformChange={setPlatform} onSortChange={setSort} onPeriodChange={setPeriod} onCreatorLevelChange={setCreatorLevel} onDurationChange={setDuration} onKeywordChange={setKeyword} onFavoriteOnlyChange={setFavoriteOnly} onSafeOnlyChange={setSafeOnly} onHighScoreOnlyChange={setHighScoreOnly} />
    <div className="section-heading">
      <div><h3>爆款带货短视频 TOP {visibleVideos.length}</h3></div>
      <div className="section-heading__actions"><label className="library-toggle"><input type="checkbox" checked={showImportedLibrary} onChange={(event) => updateDraft({ showImportedLibrary: event.target.checked })} /> 显示百应采集素材</label><span className="status red">已选 {selectedVideoIds.length} / 10</span></div>
    </div>
    {!loading && !error && hasSelectedProducts && <div className="empty" role="status" data-testid="video.match.summary">
      已选 {selectedProductIds.length} 个商品，{matchedProductCount} 个找到关联或候选素材，{unmatchedProductCount} 个暂无可用关联。
      {candidateVideoCount > 0 && <p>待核验候选素材：{candidateVideoCount} 条</p>}
      {unmatchedProductCount > 0 && <p>未匹配商品：{unmatchedProductCount} 个</p>}
      {videos.length > 0 && visibleVideos.length === 0 && <p>当前筛选已隐藏 {videos.length} 条关联素材</p>}
    </div>}
    {loading && <OperationProgress title="正在加载视频素材..." detail={videos.length ? '已加载 ' + videos.length + ' 条，继续读取中' : undefined} />}
    {error && <div className="empty error" role="alert">{error}
        <p><button type="button" className="btn outline small" onClick={() => setReload(value => value + 1)}><RefreshCw size={14} aria-hidden="true" /> 重新加载</button></p>
        {matchingSelection && !approvedOnly && <p><button type="button" className="btn outline small" onClick={() => changeView('library')}>查看全部素材库</button></p>}
    </div>}
    {!loading && !error && !visibleVideos.length && <div className="empty" role="status">{matchingSelection ? '当前选中的商品暂无匹配的视频素材' : '素材库暂无符合条件且有原视频链接的素材'}</div>}
    <div className="video-grid" aria-busy={loading}>{pageVideos.map((video) => <VideoCard key={video.id} video={video} selected={selectedVideoIds.includes(video.id)} favorite={favorites.includes(video.id)} onPreview={() => setPreview(video)} onFavorite={() => toggleFavorite(video.id)} onSelect={() => toggleSelected(video.id)} />)}</div>
    {totalPages > 1 && <nav className="video-pagination section-heading" aria-label="素材分页">
      <span>共 {visibleVideos.length} 条 · 第 {currentPage} / {totalPages} 页</span>
      <div className="section-heading__actions">
        <button type="button" className="btn outline small" aria-label="上一页素材" title="上一页素材" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
        <button type="button" className="btn outline small" aria-label="下一页素材" title="下一页素材" disabled={currentPage === totalPages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16} aria-hidden="true" /></button>
      </div>
    </nav>}
    <div className="sticky-confirm"><span>已勾选 <b>{selectedVideoIds.length}</b> 个爆款视频</span><button className="btn primary" disabled={confirmDisabled || (!confirmWithoutSelection && (!selectedVideoIds.length || loading || Boolean(error)))} onClick={onConfirm} data-testid="video.confirm">{confirmLabel}</button></div>
    {preview && <VideoPreviewModal key={preview.id} video={preview} onClose={() => setPreview(null)} />}
  </>;
}
