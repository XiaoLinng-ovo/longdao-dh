import type { VideoFilters as VideoFiltersType } from '../../features/workspace/types';
import { CREATOR_LEVELS, VIDEO_DURATIONS, VIDEO_PERIODS, VIDEO_PLATFORMS, VIDEO_SORT_OPTIONS } from './video-materials-constants';

interface Props {
  platform: string; sort: VideoFiltersType['sort']; period: string; creatorLevel: string; duration: string; keyword: string; favoriteOnly: boolean; safeOnly: boolean; highScoreOnly: boolean;
  onPlatformChange(value: string): void; onSortChange(value: VideoFiltersType['sort']): void; onPeriodChange(value: string): void;
  onCreatorLevelChange(value: string): void; onDurationChange(value: string): void; onKeywordChange(value: string): void; onFavoriteOnlyChange(value: boolean): void; onSafeOnlyChange(value: boolean): void; onHighScoreOnlyChange(value: boolean): void;
  onClear(): void;
}

type FilterSelectProps = {
  label: string;
  values: readonly string[];
  value: string;
  testId: string;
  onChange(value: string): void;
  optionLabel?(value: string): string;
};

function FilterSelect({ label, values, value, testId, onChange, optionLabel = (item) => item }: FilterSelectProps) {
  return (
    <label className="video-filter-select-group">
      <span className="video-filter-select-heading">
        <strong>{label}</strong>

      </span>
      <span className="video-filter-select-wrap">
        <select
          className="ui-select video-filter-select"
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          data-testid={testId}
        >
          {values.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
        </select>
      </span>
    </label>
  );
}

const SORT_VALUES = VIDEO_SORT_OPTIONS.map(([value]) => value) as readonly VideoFiltersType['sort'][];
const SORT_LABELS = new Map(VIDEO_SORT_OPTIONS);

export function VideoFilters({ platform, sort, period, creatorLevel, duration, keyword, favoriteOnly, safeOnly, highScoreOnly, onPlatformChange, onSortChange, onPeriodChange, onCreatorLevelChange, onDurationChange, onKeywordChange, onFavoriteOnlyChange, onSafeOnlyChange, onHighScoreOnlyChange, onClear }: Props) {
  const activeFilters = [
    platform !== '全部平台' && `平台：${platform}`,
    sort !== 'rank' && `排序：${SORT_LABELS.get(sort) ?? sort}`,
    period !== '近30天' && `时间：${period}`,
    creatorLevel !== '全部达人' && `达人：${creatorLevel}`,
    duration !== '全部时长' && `时长：${duration}`,
    keyword.trim() && `关键词：${keyword.trim()}`,
    favoriteOnly && '仅看收藏',
    safeOnly && '仅看安全素材',
    highScoreOnly && '仅看高分素材',
  ].filter(Boolean) as string[];
  return (
    <section className="card filter-card video-filter-card">
      <div className="card-body">
        <div className="video-filter-module">
          <div className="video-filter-module-heading">
            <div>
              <span className="eyebrow">素材筛选</span>
              <h3>按条件查找合适的视频素材</h3>
            </div>

          </div>

          <div className="video-filter-selects" aria-label="视频素材筛选条件">
            <FilterSelect label="平台"  values={VIDEO_PLATFORMS} value={platform} testId="video.filter" onChange={onPlatformChange} />
            <FilterSelect label="排序"  values={SORT_VALUES} value={sort} testId="video.sort.select" onChange={(value) => onSortChange(value as VideoFiltersType['sort'])} optionLabel={(value) => SORT_LABELS.get(value as VideoFiltersType['sort']) ?? value} />
            <FilterSelect label="时间"  values={VIDEO_PERIODS} value={period} testId="video.period.select" onChange={onPeriodChange} />
            <FilterSelect label="达人层级"  values={CREATOR_LEVELS} value={creatorLevel} testId="video.creator.select" onChange={onCreatorLevelChange} />
            <FilterSelect label="视频时长"  values={VIDEO_DURATIONS} value={duration} testId="video.duration.select" onChange={onDurationChange} />
          </div>

          <div className="video-filter-tools">
            <label className="search-field video-filter-search">
              <span>搜索视频</span>
              <input value={keyword} onChange={(event) => onKeywordChange(event.target.value)} placeholder="搜索标题或达人" />
            </label>
            <div className="video-filter-quick-selects" aria-label="视频素材快捷筛选">
              <FilterSelect label="收藏状态"  values={['false', 'true']} value={favoriteOnly ? 'true' : 'false'} testId="video.favorite.select" onChange={(value) => onFavoriteOnlyChange(value === 'true')} optionLabel={(value) => value === 'true' ? '仅看收藏' : '不筛选'} />
              <FilterSelect label="版权状态"  values={['false', 'true']} value={safeOnly ? 'true' : 'false'} testId="video.safe.select" onChange={(value) => onSafeOnlyChange(value === 'true')} optionLabel={(value) => value === 'true' ? '仅看安全素材' : '不筛选'} />
              <FilterSelect label="内容评分"  values={['false', 'true']} value={highScoreOnly ? 'true' : 'false'} testId="video.score.select" onChange={(value) => onHighScoreOnlyChange(value === 'true')} optionLabel={(value) => value === 'true' ? '仅看高分素材' : '不筛选'} />
            </div>
          </div>
          {activeFilters.length > 0 && <div className="active-filter-summary" aria-label="已生效筛选条件">
            <span>已筛选</span>
            <div>{activeFilters.map((filter) => <span className="filter-chip" key={filter}>{filter}</span>)}</div>
            <button type="button" className="btn ghost small" onClick={onClear}>清除筛选</button>
          </div>}
        </div>
      </div>
    </section>
  );
}
