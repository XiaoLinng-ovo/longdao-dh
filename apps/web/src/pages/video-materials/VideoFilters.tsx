import type { VideoFilters as VideoFiltersType } from '../../features/workspace/types';
import { CREATOR_LEVELS, VIDEO_DURATIONS, VIDEO_PERIODS, VIDEO_PLATFORMS, VIDEO_SORT_OPTIONS } from './video-materials-constants';

interface Props {
  platform: string; sort: VideoFiltersType['sort']; period: string; creatorLevel: string; duration: string; keyword: string; favoriteOnly: boolean; safeOnly: boolean; highScoreOnly: boolean;
  onPlatformChange(value: string): void; onSortChange(value: VideoFiltersType['sort']): void; onPeriodChange(value: string): void;
  onCreatorLevelChange(value: string): void; onDurationChange(value: string): void; onKeywordChange(value: string): void; onFavoriteOnlyChange(): void; onSafeOnlyChange(): void; onHighScoreOnlyChange(): void;
}

export function VideoFilters({ platform, sort, period, creatorLevel, duration, keyword, favoriteOnly, safeOnly, highScoreOnly, onPlatformChange, onSortChange, onPeriodChange, onCreatorLevelChange, onDurationChange, onKeywordChange, onFavoriteOnlyChange, onSafeOnlyChange, onHighScoreOnlyChange }: Props) {
  return <section className="card filter-card"><div className="card-body"><div className="filter-row">
    <label>平台<select value={platform} onChange={(event) => onPlatformChange(event.target.value)} data-testid="video.filter">{VIDEO_PLATFORMS.map((item) => <option key={item}>{item}</option>)}</select></label>
    <label>排序<select value={sort} onChange={(event) => onSortChange(event.target.value as VideoFiltersType['sort'])}>{VIDEO_SORT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label>时间<select value={period} onChange={(event) => onPeriodChange(event.target.value)}>{VIDEO_PERIODS.map((item) => <option key={item}>{item}</option>)}</select></label>
    <label>达人层级<select value={creatorLevel} onChange={(event) => onCreatorLevelChange(event.target.value)}>{CREATOR_LEVELS.map((item) => <option key={item}>{item}</option>)}</select></label>
    <label>视频时长<select value={duration} onChange={(event) => onDurationChange(event.target.value)}>{VIDEO_DURATIONS.map((item) => <option key={item}>{item}</option>)}</select></label>
    <label className="search-field">搜索视频<input value={keyword} onChange={(event) => onKeywordChange(event.target.value)} placeholder="搜索标题或达人" /></label>
    <button className={`btn ghost ${favoriteOnly ? 'selected' : ''}`} onClick={onFavoriteOnlyChange}>仅看收藏</button>
    <button className={`btn ghost ${safeOnly ? 'selected' : ''}`} onClick={onSafeOnlyChange}>仅看安全素材</button>
    <button className={`btn ghost ${highScoreOnly ? 'selected' : ''}`} onClick={onHighScoreOnlyChange}>仅看高分素材</button>
  </div></div></section>;
}
