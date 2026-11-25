import type { StoryboardDetail } from './FissionTasks';
import { recreationDurationSeconds, recreationShotSummary, recreationShotText, recreationTextKey } from './recreation-comparison';

const dimensions = [
  { field: 'voiceover', label: '完整口播' },
  { field: 'visual', label: '完整画面' },
  { field: 'subtitle', label: '字幕' },
] as const;

export type RecreationScriptReview = {
  versions: Array<{ index: number; missing: string[]; shotSummary: string }>;
  identical: Array<{ label: string; versions: number[] }>;
};

export function recreationScriptReview(variants: StoryboardDetail[]): RecreationScriptReview {
  const groups = dimensions.map(() => new Map<string, number[]>());
  const versions = variants.map((plan, index) => {
    const missing: string[] = [];
    dimensions.forEach(({ field, label }, dimension) => {
      const key = recreationTextKey(recreationShotText(plan, field));
      if (key === null) missing.push(label);
      else {
        const group = groups[dimension].get(key);
        if (group) group.push(index);
        else groups[dimension].set(key, [index]);
      }
    });
    if (recreationDurationSeconds(plan.shots) === null) missing.push('镜头时长');
    return { index, missing, shotSummary: recreationShotSummary(plan.shots) };
  });
  return { versions, identical: groups.flatMap((group, dimension) => [...group.values()]
    .filter(indices => indices.length > 1).map(indices => ({ label: dimensions[dimension].label, versions: indices }))) };
}

export const recreationVersionList = (indices: number[]) => '第 ' + indices.map(index => index + 1).join('、') + ' 版';

export function recreationReviewText(review: RecreationScriptReview, labels: string[], notes: string[]) {
  return ['全版本脚本核对', '核对范围：已有脚本的完整口播、完整画面、字幕及镜头时长；仅归一化空白，保留标点和镜头边界。不代表语义差异、事实审核或成片质量验收。',
    ...notes, '', '逐版填写情况', ...review.versions.map(version => [
      labels[version.index], version.shotSummary, version.missing.length ? '待补齐：' + version.missing.join('、') : '核对字段已填写',
    ].join(' · ')), '', '文本相同组',
    ...(review.identical.length ? review.identical.map(group => group.label + '文本相同：' + recreationVersionList(group.versions)) : ['未发现完整字段的文本相同组']),
  ].join('\n');
}
