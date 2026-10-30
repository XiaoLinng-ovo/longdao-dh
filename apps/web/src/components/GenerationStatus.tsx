import type { ReactNode } from 'react';
import { CheckCircle2, Circle, Clock3, LoaderCircle, XCircle } from 'lucide-react';
import '../styles/task-monitor.css';
import { LoadingProgress } from './LoadingProgress';
import { taskProgress } from './task-progress';

const states = {
  queued: { label: '排队中', Icon: Clock3 },
  running: { label: '执行中', Icon: LoaderCircle },
  succeeded: { label: '已完成', Icon: CheckCircle2 },
  failed: { label: '失败', Icon: XCircle },
  cancelled: { label: '已撤销', Icon: Circle },
  pending: { label: '待审核', Icon: Clock3 },
  'pending-review': { label: '待审核', Icon: Clock3 },
  pending_review: { label: '待审核', Icon: Clock3 },
  approved: { label: '已通过', Icon: CheckCircle2 },
  rejected: { label: '已驳回', Icon: XCircle },
  ready: { label: '待投放', Icon: CheckCircle2 },
  idle: { label: '待生成', Icon: Circle },
};

export function GenerationStatus({ status, children }: { status: string; children?: ReactNode }) {
  const known = Object.prototype.hasOwnProperty.call(states, status);
  const state = known ? states[status as keyof typeof states] : { label: status, Icon: Circle };
  const Icon = state.Icon;
  return <span className="run-status" data-run-state={known ? status : 'unknown'} title={state.label}>
    <span className={`run-status-icon${status === 'running' ? ' run-status-spinner' : ''}`} aria-hidden="true"><Icon size={13} /></span>
    <span>{children ?? status}</span>
  </span>;
}

export function GenerationProgress({ status, progressInfo }: { value: number; status: string; progressInfo?: unknown }) {
  const { value, label } = taskProgress({ status, progressInfo });
  return <div className="run-progress" data-run-state={status}>
    <LoadingProgress value={value} label="生成进度" active={status === 'running' || status === 'queued'} compact showValue={false} />
    <span className="run-progress-value" title={label}>{value === null || status === 'queued' ? label : value + '%'}{value !== null && status === 'running' && <small>{label}</small>}</span>
  </div>;
}
