import type { VideoFilters as VideoFiltersType } from '../../features/workspace/types';
import { CREATOR_LEVELS, VIDEO_DURATIONS, VIDEO_PERIODS, VIDEO_PLATFORMS, VIDEO_SORT_OPTIONS } from './video-materials-constants';

interface Props {
  platform: string; sort: VideoFiltersType['sort']; period: string; creatorLevel: string; duration: string; keyword: string; favoriteOnly: boolean; safeOnly: boolean; highScoreOnly: boolean;
  onPlatformChange(value: string): void; onSortChange(value: VideoFiltersType['sort']): void; onPeriodChange(value: string): void;
  onCreatorLevelChange(value: string): void; onDurationChange(value: string): void; onKeywordChange(value: string): void; onFavoriteOnlyChange(): void; onSafeOnlyChange(): void; onHighScoreOnlyChange(): void;
}

type FilterChoiceGroupProps = {
  label: string;
  hint: string;
  values: readonly string[];
  value: string;
  testIdPrefix: string;
  onChange(value: string): void;
  optionLabel?(value: string): string;
};

function FilterChoiceGroup({ label, hint, values, value, testIdPrefix, onChange, optionLabel = (item) => item }: FilterChoiceGroupProps) {
  return (
    <div className="video-filter-choice-group" data-testid={`${testIdPrefix}.group`}>
      <div className="video-filter-choice-heading">
        <span>{label}</span>
        <small>{hint}</small>
      </div>
      <div className="video-filter-choice-grid" role="group" aria-label={label}>
        {values.map((item) => {
          const selected = item === value;
          return (
            <button
              key={item}
              type="button"
              className={`video-filter-choice-card${selected ? ' selected' : ''}`}
              aria-pressed={selected}
              data-testid={`${testIdPrefix}.card.${item}`}
              onClick={() => onChange(item)}
            >
              <span aria-hidden="true">{selected ? '✓' : '○'}</span>
              <strong>{optionLabel(item)}</strong>
            </button>
          );
        })}
      </div>
      {/* 隐藏兼容选择器保留原有自动化入口，不作为用户界面展示。 */}
      <select
        className="video-filter-compat"
        aria-label={`${label}兼容选择器`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-testid={testIdPrefix === 'video.platform' ? 'video.filter' : `${testIdPrefix}.compat`}
      >
        {values.map((item) => <option key={item} value={item}>{optionLabel(item)}</option>)}
      </select>
    </div>
  );
}

const SORT_VALUES = VIDEO_SORT_OPTIONS.map(([value]) => value) as readonly VideoFiltersType['sort'][];
const SORT_LABELS = new Map(VIDEO_SORT_OPTIONS);

export function VideoFilters({ platform, sort, period, creatorLevel, duration, keyword, favoriteOnly, safeOnly, highScoreOnly, onPlatformChange, onSortChange, onPeriodChange, onCreatorLevelChange, onDurationChange, onKeywordChange, onFavoriteOnlyChange, onSafeOnlyChange, onHighScoreOnlyChange }: Props) {
  return <section className="card filter-card"><div className="card-body"><div className="video-filter-layout">
    <FilterChoiceGroup label="平台" hint="选择素材来源" values={VIDEO_PLATFORMS} value={platform} testIdPrefix="video.platform" onChange={onPlatformChange} />
    <FilterChoiceGroup label="排序" hint="选择优先级" values={SORT_VALUES} value={sort} testIdPrefix="video.sort" onChange={(value) => onSortChange(value as VideoFiltersType['sort'])} optionLabel={(value) => SORT_LABELS.get(value as VideoFiltersType['sort']) ?? value} />
    <FilterChoiceGroup label="时间" hint="选择素材周期" values={VIDEO_PERIODS} value={period} testIdPrefix="video.period" onChange={onPeriodChange} />
    <FilterChoiceGroup label="达人层级" hint="选择创作者范围" values={CREATOR_LEVELS} value={creatorLevel} testIdPrefix="video.creator" onChange={onCreatorLevelChange} />
    <FilterChoiceGroup label="视频时长" hint="选择内容长度" values={VIDEO_DURATIONS} value={duration} testIdPrefix="video.duration" onChange={onDurationChange} />
    <label className="search-field">搜索视频<input value={keyword} onChange={(event) => onKeywordChange(event.target.value)} placeholder="搜索标题或达人" /></label>
    <div className="video-filter-toggles">
      <button type="button" className={`btn ghost ${favoriteOnly ? 'selected' : ''}`} onClick={onFavoriteOnlyChange}>仅看收藏</button>
      <button type="button" className={`btn ghost ${safeOnly ? 'selected' : ''}`} onClick={onSafeOnlyChange}>仅看安全素材</button>
      <button type="button" className={`btn ghost ${highScoreOnly ? 'selected' : ''}`} onClick={onHighScoreOnlyChange}>仅看高分素材</button>
    </div>
  </div></div></section>;
}
