import { useEffect, useState } from 'react';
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

  return (
    <div className="action-progress-overlay" role="status" aria-live="polite" aria-label={`${title}，${Math.round(visibleProgress)}%`}>
      <Card className="action-progress-card">
        <div className="action-progress-visual" aria-hidden="true">
          <div className="action-progress-phone">
            <span className="action-progress-phone-speaker" />
            <span className="action-progress-phone-screen"><i /></span>
            <span className="action-progress-phone-home" />
          </div>
          <span className="action-progress-orbit action-progress-orbit-one" />
          <span className="action-progress-orbit action-progress-orbit-two" />
        </div>
        <div className="action-progress-copy">
          <strong>{title}</strong>
          <span>{detail ?? '正在准备内容，请稍候…'}</span>
        </div>
        <div className="action-progress-track" aria-hidden="true">
          <span style={{ width: `${Math.min(100, Math.max(0, visibleProgress))}%` }} />
        </div>
        <div className="action-progress-meta"><span>处理中</span><b>{Math.round(visibleProgress)}%</b></div>
      </Card>
    </div>
  );
}
