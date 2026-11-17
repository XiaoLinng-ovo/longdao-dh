export type ProgressInfo = {
  kind: 'indeterminate' | 'units';
  stage: string;
  completed?: number;
  total?: number;
  unit?: string;
  currentPercent?: number;
};

type Task = { status: string; progressInfo?: unknown; providerResult?: unknown };
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function taskProgressInfo(task: Task): ProgressInfo | undefined {
  const value = record(task.progressInfo ?? record(record(task.providerResult)?.metadata)?.progressInfo);
  if (!value || typeof value.stage !== 'string') return;
  if (value.kind === 'indeterminate') return { kind: value.kind, stage: value.stage };
  if (value.kind !== 'units' || typeof value.completed !== 'number' || typeof value.total !== 'number' ||
      !Number.isFinite(value.completed) || !Number.isFinite(value.total) || value.total <= 0 ||
      value.completed < 0 || value.completed > value.total) return;
  return { kind: value.kind, stage: value.stage, completed: value.completed, total: value.total,
    unit: typeof value.unit === 'string' ? value.unit : undefined,
    currentPercent: typeof value.currentPercent === 'number' && Number.isFinite(value.currentPercent) && value.currentPercent >= 0 && value.currentPercent <= 100 ? value.currentPercent : undefined };
}

// Legacy percentages may be stage estimates. Only measured counters or success are determinate.
export function taskProgress(task: Task, retainStoppedProgress = false): { value: number | null; label: string } {
  if (task.status === 'succeeded') return { value: 100, label: '已完成' };
  if (task.status === 'queued') return { value: 0, label: '排队中' };
  if (!retainStoppedProgress && (task.status === 'failed' || task.status === 'cancelled')) return { value: null, label: task.status === 'failed' ? '失败' : '已停止' };
  const info = taskProgressInfo(task);
  if (info?.kind === 'units') return {
    value: Math.floor((info.completed! + (info.completed! < info.total! ? (info.currentPercent ?? 0) / 100 : 0)) / info.total! * 100),
    label: info.stage + ' · 已完成 ' + info.completed + '/' + info.total + (info.unit ?? '') + (info.currentPercent === undefined ? '' : ' · 当前步骤 ' + info.currentPercent + '%'),
  };
  return { value: null, label: info?.stage || '处理中' };
}

