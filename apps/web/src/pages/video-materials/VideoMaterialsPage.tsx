import { useEffect, useMemo, useState } from 'react';
import type { VideoFilters, VideoMaterial } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';

type ListVideos = (filters: VideoFilters) => Promise<VideoMaterial[]>;

export interface VideoMaterialsPageProps {
  selectedProductIds: string[];
  selectedVideoIds: string[];
  listVideos?: ListVideos;
  onSelectedVideoIdsChange(ids: string[]): void;
  onConfirm(): void;
}

const platforms = ['全部平台', '抖音', '小红书', '快手'];

function formatDuration(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function VideoMaterialsPage({
  selectedProductIds,
  selectedVideoIds,
  listVideos = apiClient.videos.list,
  onSelectedVideoIdsChange,
  onConfirm,
}: VideoMaterialsPageProps) {
  const [platform, setPlatform] = useState('全部平台');
  const [sort, setSort] = useState<VideoFilters['sort']>('rank');
  const [keyword, setKeyword] = useState('');
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [videos, setVideos] = useState<VideoMaterial[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<VideoMaterial | null>(null);

  const filters = useMemo<VideoFilters>(() => ({
    keyword,
    platform,
    sort,
    favoriteOnly,
  }), [keyword, platform, sort, favoriteOnly]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    listVideos(filters)
      .then((items) => {
        if (!active) return;
        const scoped = selectedProductIds.length
          ? items.filter((item) => selectedProductIds.includes(item.productId))
          : items;
        setVideos(scoped);
      })
      .catch(() => {
        if (active) setError('视频素材暂时无法加载，请稍后重试。');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [filters, listVideos, selectedProductIds]);

  const visibleVideos = favoriteOnly ? videos.filter((item) => favorites.includes(item.id)) : videos;

  const toggleSelected = (id: string) => {
    onSelectedVideoIdsChange(selectedVideoIds.includes(id)
      ? selectedVideoIds.filter((item) => item !== id)
      : [...selectedVideoIds, id]);
  };

  const toggleFavorite = (id: string) => {
    setFavorites((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  };

  return <>
    <div className="page-header">
      <div>
        <span className="eyebrow">02 · 短视频素材</span>
        <h2>匹配高转化内容</h2>
        <p>从全网爆款内容中筛选适合当前商品的素材，确认后进入裂变分析</p>
      </div>
      <span className="status green">素材库已更新</span>
    </div>

    <section className="card filter-card"><div className="card-body"><div className="filter-row">
      <label>平台<select value={platform} onChange={(event) => setPlatform(event.target.value)} data-testid="video.filter">{platforms.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>排序<select value={sort} onChange={(event) => setSort(event.target.value as VideoFilters['sort'])}><option value="rank">综合排序</option><option value="views">播放量排序</option><option value="conversion">转化率排序</option></select></label>
      <label className="search-field">搜索视频<input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索标题或达人" /></label>
      <button className={`btn ghost ${favoriteOnly ? 'selected' : ''}`} onClick={() => setFavoriteOnly((value) => !value)}>仅看收藏</button>
    </div></div></section>

    <div className="section-heading"><div><h3>爆款带货短视频 TOP {visibleVideos.length}</h3><span>全网扫描匹配 · 按带货效果排序</span></div><span className="status red">已选 {selectedVideoIds.length} / 10</span></div>
    {loading && <div className="empty" role="status">正在加载视频素材...</div>}
    {error && <div className="empty error" role="alert">{error}</div>}
    {!loading && !error && !visibleVideos.length && <div className="empty" role="status">暂无匹配的视频素材</div>}
    <div className="video-grid">{visibleVideos.map((video) => <article className={`video-card ${selectedVideoIds.includes(video.id) ? 'checked' : ''}`} key={video.id} data-testid={`video.card.${video.id}`}>
      <button className="video-preview" onClick={() => setPreview(video)} data-testid={`video.preview.open.${video.id}`}><span>▶</span><small>{formatDuration(video.durationSeconds)}</small></button>
      <div className="video-body"><div className="video-title"><h4>{video.title}</h4><button className={`favorite ${favorites.includes(video.id) ? 'on' : ''}`} onClick={() => toggleFavorite(video.id)} aria-label={`收藏${video.title}`} data-testid={`video.favorite.toggle.${video.id}`}>♡</button></div>
        <p>{video.creatorName} · {video.platform}</p><div className="video-metrics"><span>播放 <b>{(video.views / 10000).toFixed(0)}W</b></span><span>转化 <b>{video.conversionRate}%</b></span><button className={`btn ${selectedVideoIds.includes(video.id) ? 'primary' : 'outline'} small`} onClick={() => toggleSelected(video.id)} data-testid={`video.select.${video.id}`}>{selectedVideoIds.includes(video.id) ? '已选择' : '选择素材'}</button></div>
      </div>
    </article>)}</div>
    <div className="sticky-confirm"><span>已勾选 <b>{selectedVideoIds.length}</b> 个爆款视频，确认后自动进行单帧分析</span><button className="btn primary" disabled={!selectedVideoIds.length} onClick={onConfirm} data-testid="video.confirm">确认视频，开始裂变分析 ↗</button></div>

    {preview && <div className="modal-backdrop" onClick={() => setPreview(null)}><div className="modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}><button className="modal-close" onClick={() => setPreview(null)} data-testid="video.preview.close">×</button><div className="preview-stage"><span>▶</span><p>{preview.sourceUrl ? '视频预览' : '演示预览（暂无媒体来源）'}</p></div><h3>{preview.title}</h3><p>{preview.creatorName} · {preview.platform} · {preview.views.toLocaleString()} 播放</p><button className="btn primary" onClick={() => setPreview(null)}>关闭预览</button></div></div>}
  </>;
}
