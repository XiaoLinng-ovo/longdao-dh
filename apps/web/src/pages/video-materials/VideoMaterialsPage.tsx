import { useEffect, useMemo, useState } from 'react';
import type { VideoFilters, VideoMaterial } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';
import { ServerApiError } from '../../services/server-api';
import { VideoCard } from './VideoCard';
import { VideoFilters as VideoFiltersPanel } from './VideoFilters';
import { VideoPreviewModal } from './VideoPreviewModal';

type ListVideos = (filters: VideoFilters) => Promise<VideoMaterial[]>;
export interface VideoMaterialsPageProps { selectedProductIds: string[]; selectedVideoIds: string[]; listVideos?: ListVideos; onSelectedVideoIdsChange(ids: string[]): void; onConfirm(): void; approvedOnly?: boolean; onUseApprovedForAdflow?(videoIds: string[]): void; }

export function VideoMaterialsPage({ selectedProductIds, selectedVideoIds, listVideos = apiClient.videos.list, onSelectedVideoIdsChange, onConfirm, approvedOnly = false, onUseApprovedForAdflow }: VideoMaterialsPageProps) {
  const [platform, setPlatform] = useState('全部平台'); const [sort, setSort] = useState<VideoFilters['sort']>('rank'); const [keyword, setKeyword] = useState('');
  const [favoriteOnly, setFavoriteOnly] = useState(false); const [safeOnly, setSafeOnly] = useState(false); const [highScoreOnly, setHighScoreOnly] = useState(false); const [period, setPeriod] = useState('近7天'); const [creatorLevel, setCreatorLevel] = useState('全部达人'); const [duration, setDuration] = useState('全部时长');
  const [favorites, setFavorites] = useState<string[]>([]); const [videos, setVideos] = useState<VideoMaterial[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [preview, setPreview] = useState<VideoMaterial | null>(null); const [usingLibraryFallback, setUsingLibraryFallback] = useState(false);
  const selectedProductIdSet = useMemo(() => new Set(selectedProductIds), [selectedProductIds]);
  const approvedMaterials = approvedOnly ? videos.filter((item) => item.reviewStatus === 'approved' && selectedProductIdSet.has(item.productId)) : [];
  const filters = useMemo<VideoFilters>(() => ({ keyword, platform, sort, favoriteOnly, safeOnly, highScoreOnly, period, creatorLevel, duration, productIds: selectedProductIds }), [keyword, platform, sort, favoriteOnly, safeOnly, highScoreOnly, period, creatorLevel, duration, selectedProductIds]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setUsingLibraryFallback(false);

    const loadVideos = async () => {
      try {
        const items = await listVideos(filters);
        if (!active) return;

        if (selectedProductIds.length > 0 && items.length === 0) {
          const libraryFilters: VideoFilters = { ...filters };
          delete libraryFilters.productIds;
          const libraryItems = await listVideos(libraryFilters);
          if (!active) return;
          setVideos(libraryItems);
          setUsingLibraryFallback(libraryItems.length > 0);
          return;
        }

        setVideos(items);
      } catch (reason) {
        if (active) setError(reason instanceof ServerApiError ? reason.message : '视频素材暂时无法加载，请稍后重试。');
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadVideos();
    return () => { active = false; };
  }, [filters, listVideos, selectedProductIds.length]);
  const hasSelectedProducts = selectedProductIds.length > 0;
  const shouldFilterBySelectedProducts = hasSelectedProducts && !usingLibraryFallback;
  const visibleVideos = videos.filter((item) =>
    (!shouldFilterBySelectedProducts || selectedProductIdSet.has(item.productId)) &&
    (!favoriteOnly || favorites.includes(item.id)) &&
    (!safeOnly || item.copyrightStatus === 'safe') &&
    (!highScoreOnly || (item.score ?? 0) >= 90)
  );
  const toggleSelected = (id: string) => onSelectedVideoIdsChange(selectedVideoIds.includes(id) ? selectedVideoIds.filter((item) => item !== id) : [...selectedVideoIds, id]);
  const toggleFavorite = (id: string) => setFavorites((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  return <>
    <div className="page-header"><div><span className="eyebrow">短视频素材</span><h2>匹配高转化内容</h2><p>从全网爆款内容中筛选适合当前商品的素材，确认后进入裂变分析</p></div><span className="status green">素材库已更新</span>{approvedOnly && approvedMaterials.length > 0 ? <button className="btn outline" onClick={() => onUseApprovedForAdflow?.(approvedMaterials.map((item) => item.id))}>已通过素材去投流 ↗</button> : null}</div>
    <VideoFiltersPanel platform={platform} sort={sort} period={period} creatorLevel={creatorLevel} duration={duration} keyword={keyword} favoriteOnly={favoriteOnly} safeOnly={safeOnly} highScoreOnly={highScoreOnly} onPlatformChange={setPlatform} onSortChange={setSort} onPeriodChange={setPeriod} onCreatorLevelChange={setCreatorLevel} onDurationChange={setDuration} onKeywordChange={setKeyword} onFavoriteOnlyChange={setFavoriteOnly} onSafeOnlyChange={setSafeOnly} onHighScoreOnlyChange={setHighScoreOnly} />
    <div className="section-heading"><div><h3>爆款带货短视频 TOP {visibleVideos.length}</h3><span>全网扫描匹配 · 按带货效果排序</span></div><span className="status red">已选 {selectedVideoIds.length} / 10</span></div>
    {usingLibraryFallback && <div className="empty video-library-fallback" role="status">当前商品暂无专属素材，已展示素材库中的可用推荐</div>}
    {loading && <div className="empty" role="status">正在加载视频素材...</div>}{error && <div className="empty error" role="alert">{error}</div>}{!loading && !error && !visibleVideos.length && <div className="empty" role="status">暂无匹配的视频素材</div>}
    <div className="video-grid">{visibleVideos.map((video) => <VideoCard key={video.id} video={video} selected={selectedVideoIds.includes(video.id)} favorite={favorites.includes(video.id)} onPreview={() => setPreview(video)} onFavorite={() => toggleFavorite(video.id)} onSelect={() => toggleSelected(video.id)} />)}</div>
    <div className="sticky-confirm"><span>已勾选 <b>{selectedVideoIds.length}</b> 个爆款视频，确认后自动进行单帧分析</span><button className="btn primary" disabled={!selectedVideoIds.length} onClick={onConfirm} data-testid="video.confirm">确认视频，开始裂变分析 ↗</button></div>
    {preview && <VideoPreviewModal video={preview} onClose={() => setPreview(null)} />}
  </>;
}
