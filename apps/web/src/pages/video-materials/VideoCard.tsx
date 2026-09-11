import type { VideoMaterial } from '../../features/workspace/types';
import { formatDuration } from './video-materials-constants';

interface Props { video: VideoMaterial; selected: boolean; favorite: boolean; onPreview(): void; onFavorite(): void; onSelect(): void; }
export function VideoCard({ video, selected, favorite, onPreview, onFavorite, onSelect }: Props) {
  return <article className={`video-card ${selected ? 'checked' : ''}`} data-testid={`video.card.${video.id}`}>
    <button className="video-preview" onClick={onPreview} data-testid={`video.preview.open.${video.id}`}><span>▶</span><small>{formatDuration(video.durationSeconds)}</small></button>
    <div className="video-body"><div className="video-title"><h4>{video.title}</h4><button className={`favorite ${favorite ? 'on' : ''}`} onClick={onFavorite} aria-label={`收藏${video.title}`} data-testid={`video.favorite.toggle.${video.id}`}>♡</button></div>
      <p>{video.creatorName} · {video.platform}</p><div className="video-metrics"><span>播放 <b>{(video.views / 10000).toFixed(0)}W</b></span><span>转化 <b>{video.conversionRate}%</b></span><button className={`btn ${selected ? 'primary' : 'outline'} small`} onClick={onSelect} data-testid={`video.select.${video.id}`}>{selected ? '已选择' : '选择素材'}</button></div>
    </div>
  </article>;
}
