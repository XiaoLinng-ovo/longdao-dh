import { LoadingProgress } from './LoadingProgress';

export function OperationProgress({ active = true, title, detail, value = null }: {
  active?: boolean; title: string; detail?: string; value?: number | null;
}) {
  if (!active) return null;
  return <section className="operation-progress" role="status" aria-live="polite" aria-busy="true">
    <div className="operation-progress-heading"><strong>{title}</strong>{detail && <span>{detail}</span>}</div>
    <LoadingProgress value={value} label={title + '进度'} active />
  </section>;
}

