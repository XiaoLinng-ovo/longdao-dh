import { Card } from './ui';
import { LoadingProgress } from './LoadingProgress';

type ActionProgressOverlayProps = {
  open: boolean;
  title: string;
  detail?: string;
  progress: number | null;
};

export function ActionProgressOverlay({ open, title, detail, progress }: ActionProgressOverlayProps) {
  if (!open) return null;
  const value = progress !== null && Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : null;
  return (
    <div className="action-progress-overlay" role="status" aria-live="polite" aria-label={title}>
      <Card className="action-progress-card">
        <div className="action-progress-copy">
          <strong>{title}</strong>
          <span>{detail ?? '正在处理，请稍候…'}</span>
        </div>
        <LoadingProgress value={value} label={title + '进度'} active showValue={false} />
        <div className="action-progress-meta"><span>处理中</span><b>{value === null ? '等待处理结果' : value + '%'}</b></div>
      </Card>
    </div>
  );
}
