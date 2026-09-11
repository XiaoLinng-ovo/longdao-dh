export const taskStatuses = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type TaskStatus = (typeof taskStatuses)[number];

export const generationTaskTypes = ['frame-analysis', 'storyboard', 'product-video', 'batch-fission'] as const;
export type GenerationTaskType = (typeof generationTaskTypes)[number];

export type TaskCommand = 'start' | 'complete' | 'fail' | 'cancel' | 'retry';

export type TaskCommandSpec = {
  from: TaskStatus[];
  to: TaskStatus;
  event: string;
  audit: string;
  requires?: 'outputAssetId' | 'errorCode';
};

export const taskCommands: Record<TaskCommand, TaskCommandSpec> = {
  start: { from: ['queued'], to: 'running', event: 'started', audit: 'task.start' },
  complete: { from: ['running'], to: 'succeeded', event: 'completed', audit: 'task.complete', requires: 'outputAssetId' },
  fail: { from: ['running'], to: 'failed', event: 'failed', audit: 'task.fail', requires: 'errorCode' },
  cancel: { from: ['queued'], to: 'cancelled', event: 'cancelled', audit: 'task.cancel' },
  retry: { from: ['failed'], to: 'queued', event: 'retried', audit: 'task.retry' },
};

export function taskTransition(current: TaskStatus, command: TaskCommand): TaskCommandSpec | null {
  const spec = taskCommands[command];
  if (!spec) return null;
  if (current === spec.to) return spec;
  if (spec.from.includes(current)) return spec;
  return null;
}
