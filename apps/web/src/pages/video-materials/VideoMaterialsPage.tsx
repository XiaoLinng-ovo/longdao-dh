import { useEffect, useMemo, useState } from 'react';
import type { VideoFilters, VideoMaterial } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';
import { VideoCard } from './VideoCard';
import { VideoFilters as VideoFiltersPanel } from './VideoFilters';
import { VideoPreviewModal } from './VideoPreviewModal';

type ListVideos = (filters: VideoFilters) => Promise<VideoMaterial[]>;
export interface VideoMaterialsPageProps { selectedProductIds: string[]; selectedVideoIds: string[]; listVideos?: ListVideos; onSelectedVideoIdsChange(ids: string[]): void; onConfirm(): void; }

export function VideoMaterialsPage({ selectedProductIds, selectedVideoIds, listVideos = apiClient.videos.list, onSelectedVideoIdsChange, onConfirm }: VideoMaterialsPageProps) {
  const [platform, setPlatform] = useState('全部平台'); const [sort, setSort] = useState<VideoFilters['sort']>('rank'); const [keyword, setKeyword] = useState('');
  const [favoriteOnly, setFavoriteOnly] = useState(false); const [period, setPeriod] = useState('近7天'); const [creatorLevel, setCreatorLevel] = useState('全部达人'); const [duration, setDuration] = useState('全部时长');
  const [favorites, setFavorites] = useState<string[]>([]); const [videos, setVideos] = useState<VideoMaterial[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [preview, setPreview] = useState<VideoMaterial | null>(null);
  const filters = useMemo<VideoFilters>(() => ({ keyword, platform, sort, favoriteOnly, period, creatorLevel, duration }), [keyword, platform, sort, favoriteOnly, period, creatorLevel, duration]);
  useEffect(() => { let active = true; setLoading(true); setError(''); listVideos(filters).then((items) => { if (!active) return; setVideos(selectedProductIds.length ? items.filter((item) => selectedProductIds.includes(item.productId)) : items); }).catch(() => { if (active) setError('视频素材暂时无法加载，请稍后重试。'); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, [filters, listVideos, selectedProductIds]);
  const visibleVideos = favoriteOnly ? videos.filter((item) => favorites.includes(item.id)) : videos;
  const toggleSelected = (id: string) => onSelectedVideoIdsChange(selectedVideoIds.includes(id) ? selectedVideoIds.filter((item) => item !== id) : [...selectedVideoIds, id]);
  const toggleFavorite = (id: string) => setFavorites((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  return <>
    <div className="page-header"><div><span className="eyebrow">02 · 短视频素材</span><h2>匹配高转化内容</h2><p>从全网爆款内容中筛选适合当前商品的素材，确认后进入裂变分析</p></div><span className="status green">素材库已更新</span></div>
    <VideoFiltersPanel platform={platform} sort={sort} period={period} creatorLevel={creatorLevel} duration={duration} keyword={keyword} favoriteOnly={favoriteOnly} onPlatformChange={setPlatform} onSortChange={setSort} onPeriodChange={setPeriod} onCreatorLevelChange={setCreatorLevel} onDurationChange={setDuration} onKeywordChange={setKeyword} onFavoriteOnlyChange={() => setFavoriteOnly((value) => !value)} />
    <div className="section-heading"><div><h3>爆款带货短视频 TOP {visibleVideos.length}</h3><span>全网扫描匹配 · 按带货效果排序</span></div><span className="status red">已选 {selectedVideoIds.length} / 10</span></div>
    {loading && <div className="empty" role="status">正在加载视频素材...</div>}{error && <div className="empty error" role="alert">{error}</div>}{!loading && !error && !visibleVideos.length && <div className="empty" role="status">暂无匹配的视频素材</div>}
    <div className="video-grid">{visibleVideos.map((video) => <VideoCard key={video.id} video={video} selected={selectedVideoIds.includes(video.id)} favorite={favorites.includes(video.id)} onPreview={() => setPreview(video)} onFavorite={() => toggleFavorite(video.id)} onSelect={() => toggleSelected(video.id)} />)}</div>
    <div className="sticky-confirm"><span>已勾选 <b>{selectedVideoIds.length}</b> 个爆款视频，确认后自动进行单帧分析</span><button className="btn primary" disabled={!selectedVideoIds.length} onClick={onConfirm} data-testid="video.confirm">确认视频，开始裂变分析 ↗</button></div>
    {preview && <VideoPreviewModal video={preview} onClose={() => setPreview(null)} />}
  </>;
}
