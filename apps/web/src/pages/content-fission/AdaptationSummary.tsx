import { ChevronDown, ClipboardCheck } from 'lucide-react';
import type { AdaptationSummary as Summary } from '../../services/fission-batch-api';

export function AdaptationSummary({ summary, needsReview, stale, onReviewFacts }: {
  summary?: Summary; needsReview: boolean; stale: boolean; onReviewFacts: () => void;
}) {
  if (!summary || summary.version !== 1) return null;
  const status = stale ? '状态待同步' : needsReview || summary.status === 'needs-review' ? '分镜待确认或资料已变化' :
    summary.status === 'current' ? '本次分镜已确认' : '等待新脚本';
  return <details className="creative-adaptation">
    <summary><ChevronDown size={16} aria-hidden="true"/><strong>改编依据</strong><span>{status}</span></summary>
    <div className="creative-adaptation-body">
      {summary.variants?.map(variant=><section className="creative-adaptation-variant" key={variant.index} aria-label={'第 '+variant.index+' 版取舍'}>
        <h4>第 {variant.index} 版 · {variant.sourceDurationSeconds===null?'参考时长未知':variant.sourceDurationSeconds+' 秒参考'} → {variant.targetDurationSeconds} 秒成片</h4>
        <dl><div><dt>核心表达</dt><dd>{variant.coreFacts.join('；')||'待核对主体事实'}</dd></div>
          <div><dt>保留方法</dt><dd>{variant.retainedMethods.map(method=>method.label).join('、')}</dd></div>
          <div><dt>本版舍弃</dt><dd>{variant.omittedMethods.length?variant.omittedMethods.map(method=><p key={method.key}>{method.label}：{method.reason}</p>):'无'}</dd></div>
        </dl>
      </section>)}
      <section aria-label="借鉴方法"><h4>借鉴方法</h4>
        <dl>{summary.methods.map(method => <div key={method.key}><dt>{method.label}</dt><dd>{method.available ? '已提取抽象方法' : '暂无可验证记录'}</dd></div>)}</dl>
      </section>
      <section aria-label="本次替换规则"><h4>本次替换规则</h4>
        <dl>{summary.replacements.map(replacement => <div key={replacement.label}><dt>{replacement.label}</dt><dd>{replacement.description}</dd></div>)}</dl>
      </section>
      <section aria-label="理解覆盖"><h4>理解覆盖</h4><p>{summary.coverage.description}</p>
        {summary.coverage.omittedSegments !== undefined && summary.coverage.omittedSegments > 0 && <p>已排除存疑口播：{summary.coverage.omittedSegments} 段</p>}
      </section>
    </div>
    <button type="button" className="btn outline" onClick={onReviewFacts}><ClipboardCheck size={16}/>核对主体资料</button>
  </details>;
}
