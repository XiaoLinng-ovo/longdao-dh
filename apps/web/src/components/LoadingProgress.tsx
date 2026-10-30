import type { CSSProperties } from 'react';
import './loading-progress.css';

export function LoadingProgress({ value, label, active = false, compact = false, showValue = true }: {
  value: number | null; label: string; active?: boolean; compact?: boolean; showValue?: boolean;
}) {
  const measured = value !== null && Number.isFinite(value);
  const percentage = measured ? Math.max(0, Math.min(100, value)) : null;
  const style = { '--loading-progress': (percentage ?? 0) + '%' } as CSSProperties;
  return <div className={'loading-progress' + (compact ? ' loading-progress-compact' : '')}
    data-indeterminate={!measured} data-active={active} data-complete={percentage === 100} style={style}>
    {showValue && <div className="loading-progress-readout"><b>{percentage === null ? '进度待返回' : Number(percentage.toFixed(1)) + '%'}</b></div>}
    <div className="loading-progress-rail">
    <div className="loading-progress-track" role="progressbar" aria-label={label}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage ?? undefined}
      aria-valuetext={percentage === null ? (active ? '处理中，等待真实进度' : '暂无进度') : undefined}>
      <span className="loading-progress-fill" />
    </div>
    {(active || percentage === 100) && <span className="loading-runner-lane" aria-hidden="true"><span className="loading-runner"><span className="loading-phone"><span className="loading-phone-speaker" /><span className="loading-phone-screen"><i /></span><span className="loading-phone-home" /></span></span></span>}
    </div>
  </div>;
}
