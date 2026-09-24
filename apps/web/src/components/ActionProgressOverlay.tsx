import { useEffect, useState, type CSSProperties } from 'react';
import { Card } from './ui';

type ActionProgressOverlayProps = {
  open: boolean;
  title: string;
  detail?: string;
  progress: number;
};

export function ActionProgressOverlay({ open, title, detail, progress }: ActionProgressOverlayProps) {
  const [visibleProgress, setVisibleProgress] = useState(progress);

  useEffect(() => {
    if (!open) {
      setVisibleProgress(0);
      return;
    }
    setVisibleProgress(progress);
  }, [open, progress]);

  if (!open) return null;

  const clampedProgress = Math.min(100, Math.max(0, visibleProgress));
  const progressStyle = { '--progress': `${clampedProgress}%` } as CSSProperties;

  return (
    <div className="action-progress-overlay" role="status" aria-live="polite" aria-label={`${title}，${Math.round(clampedProgress)}%`}>
      <Card className="action-progress-card">
        <div className="action-progress-copy">
          <strong>{title}</strong>
          <span>{detail ?? '正在准备内容，请稍候…'}</span>
        </div>
        <div className="action-progress-track-wrap" aria-hidden="true">
          <div className="action-progress-track" style={progressStyle}>
            <span style={{ width: `${clampedProgress}%` }} />
          </div>
          <div className="action-progress-phone" style={{ left: `${clampedProgress}%` }}>
            <span className="action-progress-phone-speaker" />
            <span className="action-progress-phone-screen"><i /></span>
            <span className="action-progress-phone-home" />
          </div>
        </div>
        <div className="action-progress-meta"><span>处理中</span><b>{Math.round(clampedProgress)}%</b></div>
      </Card>
    </div>
  );
}
