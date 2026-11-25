import { Columns2, Download } from 'lucide-react';
import type { RecreationPolicy } from '../../app/types';
import { saveExport } from '../../services/fission-export';
import type { StoryboardDetail } from './FissionTasks';
import { recreationStrategyLabels } from './recreation-strategies';
import { recreationReviewText, recreationScriptReview, recreationVersionList } from './recreation-script-review';

type Props = {
  variants: StoryboardDetail[]; scriptPolicy?: RecreationPolicy; notes: string[]; position: number;
  onCompare: (left: number, right: number, label: string) => void;
};

export function RecreationScriptReview({ variants, scriptPolicy, notes, position, onCompare }: Props) {
  const review = recreationScriptReview(variants);
  const incomplete = review.versions.filter(version => version.missing.length > 0).length;
  const strategy = (index: number) => recreationStrategyLabels[scriptPolicy?.variants[index] ?? 'structure'];
  return <section className="recreation-script-review" aria-label="全版本脚本核对">
    <div className="recreation-review-heading"><h4>全版本核对</h4>
      <button type="button" className="btn outline" onClick={() => saveExport(new Blob([recreationReviewText(review,
        variants.map((_, index) => '第 ' + (index + 1) + ' 版 · 脚本策略：' + strategy(index)), notes)], { type: 'text/plain;charset=utf-8' }),
      '脚本核对_素材' + (position + 1) + '.txt')}><Download size={16} aria-hidden="true"/>导出核对清单</button>
    </div>
    <p className="recreation-review-counts">{variants.length} 版 · {review.identical.length} 组文本相同 · {incomplete} 版待补齐</p>
    <ul className="recreation-review-versions" aria-label="逐版填写情况">{review.versions.map(version => <li key={version.index}>
      <div><strong>第 {version.index + 1} 版</strong><span>{strategy(version.index)}</span><small>{version.shotSummary}</small></div>
      <span data-incomplete={version.missing.length > 0}>{version.missing.length ? '待补齐：' + version.missing.join('、') : '核对字段已填写'}</span>
    </li>)}</ul>
    {review.identical.length > 0 ? <ul className="recreation-review-identical" aria-label="文本相同组">{review.identical.map(group => <li key={group.label + '-' + group.versions[0]}>
      <div><strong>{group.label}文本相同</strong><span>{recreationVersionList(group.versions)}</span></div>
      <div className="recreation-review-actions">{group.versions.slice(1).map(index => {
        const name = '对照' + recreationVersionList([group.versions[0], index]) + group.label;
        return <button key={index} type="button" className="btn outline" title={name} aria-label={name}
          onClick={() => onCompare(group.versions[0], index, group.label)}><Columns2 size={16} aria-hidden="true"/><span>{group.versions[0] + 1} / {index + 1}</span></button>;
      })}</div>
    </li>)}</ul> : <p className="recreation-review-empty">未发现完整字段的文本相同组</p>}
  </section>;
}
