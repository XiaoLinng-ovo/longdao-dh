import type { VideoMaterial } from '../../features/workspace/types';
import { formatDuration } from './video-materials-constants';

const copyrightLabel = (status?: VideoMaterial['copyrightStatus']) => status === 'safe' ? '安全' : status === 'review' ? '需确认' : status === 'risk' ? '版权风险' : '未检测';

interface Props { video: VideoMaterial; selected: boolean; favorite: boolean; onPreview(): void; onFavorite(): void; onSelect(): void; }
export function VideoCard({ video, selected, favorite, onPreview, onFavorite, onSelect }: Props) {
  return <article className={`video-card ${selected ? 'checked' : ''}`} data-testid={`video.card.${video.id}`}>
    <button className="video-preview" onClick={onPreview} data-testid={`video.preview.open.${video.id}`}><span>▶</span><small>{formatDuration(video.durationSeconds)}</small></button>
    <div className="video-body"><div className="video-title"><h4>{video.title}</h4><button className={`favorite ${favorite ? 'on' : ''}`} onClick={onFavorite} aria-label={`收藏${video.title}`} data-testid={`video.favorite.toggle.${video.id}`}>♡</button></div>
      <p>{video.creatorName} · {video.platform}</p>{video.score !== undefined && <span className="material-score" data-testid={`video.score.${video.id}`} title="综合货盘匹配、播放、转化和版权安全生成">素材评分 {video.score}</span>}{video.copyrightStatus && <span className={`material-copyright ${video.copyrightStatus}`} data-testid={`video.copyright.${video.id}`} title={video.copyrightHint || copyrightLabel(video.copyrightStatus)}>{copyrightLabel(video.copyrightStatus)}</span>}{video.copyrightHint && <small className="material-copy-hint">{video.copyrightHint}</small>}<div className="video-metrics"><span>播放 <b>{(video.views / 10000).toFixed(0)}W</b></span><span>转化 <b>{video.conversionRate}%</b></span><button className={`btn ${selected ? 'primary' : 'outline'} small`} onClick={onSelect} data-testid={`video.select.${video.id}`}>{selected ? '已选择' : '选择素材'}</button></div>
    </div>
  </article>;
}
