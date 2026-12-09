import type { VideoMaterial } from '../../features/workspace/types';
import { Heart, Play, Star } from 'lucide-react';
import { formatDuration } from './video-materials-constants';
import { VideoCover } from './VideoCover';
import { videoReadiness } from '../../services/video-readiness';

const copyrightLabel = (status?: VideoMaterial['copyrightStatus']) => status === 'safe' ? '安全' : status === 'review' ? '需确认' : status === 'risk' ? '版权风险' : '未检测';

interface Props { video: VideoMaterial; selected: boolean; favorite: boolean; favoriteDisabled?: boolean; liked?:boolean; likeDisabled?:boolean; onLike?():void; onPreview(): void; onFavorite(): void; onSelect(): void; }
export function VideoCard({ video, selected, favorite, favoriteDisabled = false, liked=false, likeDisabled=false, onLike, onPreview, onFavorite, onSelect }: Props) {
  const originalUrl = video.originalSourceUrl || (/^\d{10,25}$/.test(video.sourceVideoId ?? '')
    ? `https://www.douyin.com/video/${video.sourceVideoId}` : video.sourceUrl);
  const { playable: uploaded, readyForFission, label: ingestLabel } = videoReadiness(video);
  const fieldLabels: Record<string, string> = {
    creatorFollowers: '达人粉丝数', creatorFollowersRuleAbove50000Unspecified: '5万粉以上计分规则未明确',
    videoSettlementYuan: '视频结算金额', totalPlayCountK: '视频播放量',
  };
  const scoreTitle = [
    '粉丝数得分×40% + 千次播放结算得分×60%；转化率TOP5排名单独核验，不叠加未给权重的分数。',
    `粉丝分：${video.creatorFollowersScore ?? '-'}；千次播放结算：${video.settlementPerThousandPlays?.toFixed(2) ?? '-'}元，${video.settlementPerThousandPlaysScore ?? '-'}分。`,
    ...(video.scoreEstimated ? ['结算为区间或下限，按下限估算，不代表真实分数。'] : []),
    ...(video.scoreMissingFields?.length ? [`待确认：${video.scoreMissingFields.map((field) => fieldLabels[field] ?? field).join('、')}`] : []),
  ].join('\n');
  return <article className={`video-card ${selected ? 'checked' : ''}`} data-testid={`video.card.${video.id}`}>
    <button className="video-preview" onClick={onPreview} data-testid={`video.preview.open.${video.id}`} aria-label={uploaded ? `播放${video.title}` : `查看${video.title}入库状态`}>
      <VideoCover src={video.coverUrl} revision={video.assetId || video.previewUrl} />
      {uploaded && <span className="video-cover-action" data-testid={`video.cover-action.${video.id}`}><Play size={18} fill="currentColor" aria-hidden="true" /></span>}
      <small>{video.durationSeconds > 0 ? formatDuration(video.durationSeconds) : readyForFission ? '已入库' : uploaded ? '可预览' : '待下载'}</small>
    </button>
    <div className="video-body"><div className="video-title"><h4>{video.title}</h4>{onLike && <button className={"favorite " + (liked ? "on" : "")} onClick={onLike} disabled={likeDisabled} aria-pressed={liked} title={liked ? "取消喜欢" : "喜欢素材"} aria-label={"喜欢" + video.title} data-testid={"video.like.toggle." + video.id}><Heart size={16} fill={liked ? "currentColor" : "none"} aria-hidden="true"/></button>}<button className={`favorite ${favorite ? 'on' : ''}`} onClick={onFavorite} disabled={favoriteDisabled} aria-busy={favoriteDisabled} aria-pressed={favorite} title={favoriteDisabled ? '正在同步收藏' : favorite ? '取消收藏' : '收藏素材'} aria-label={`收藏${video.title}`} data-testid={`video.favorite.toggle.${video.id}`}><Star size={16} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" /></button></div>
      {video.matchBasis === 'exact_title_category' && <span className="status" data-testid={`video.match.candidate.${video.id}`}>同名同类候选 · 商品 ID 待核验</span>}
      <p>{video.creatorName} · {video.platform}{video.categoryPath ? ` · ${video.categoryPath}` : ''}</p>
      <span className="material-score" data-testid={`video.score.${video.id}`} title={scoreTitle}>素材评分{video.scoreEstimated && video.score !== undefined ? '（估算）' : ''} {video.score ?? '待确认'}</span>
      {video.selectionRulePending?.includes('merchantAccountType') && <span className="status" title="采集数据没有商家号标识，不能确认已排除商家号，也不能确认转化率TOP5">TOP5待核验</span>}
      {video.topFiveQualified && <span className="status green">转化率TOP5</span>}
      <span className={`status ${readyForFission ? 'green' : ''}`} data-testid={`video.ingest.${video.id}`}>{ingestLabel}</span>
      {video.copyrightStatus && <span className={`material-copyright ${video.copyrightStatus}`} data-testid={`video.copyright.${video.id}`} title={video.copyrightHint || copyrightLabel(video.copyrightStatus)}>{copyrightLabel(video.copyrightStatus)}</span>}{originalUrl && <a className="video-source-link" href={originalUrl} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()} data-testid={`video.source.${video.id}`}>打开原视频 ↗</a>}<div className="video-metrics"><span>播放 <b>{video.views > 0 ? `${(video.views / 10000).toFixed(0)}W` : '待同步'}</b></span><span title="转化率区间按下限做参考排序；超过100%的异常值不参与排名">转化 <b>{video.conversionRateRaw || (video.conversionRate > 0 ? `${video.conversionRate}%` : '待同步')}</b></span><button className={`btn ${selected ? 'primary' : 'outline'} small`} onClick={onSelect} data-testid={`video.select.${video.id}`}>{selected ? '已选择' : '选择素材'}</button></div>
    </div>
  </article>;
}
