import { recordTaskFailure } from '../infrastructure/task-failure-logs.js';

type LoggedJob = { id?: string; data: Record<string, unknown> };

export async function runWithTaskFailureLogging<T>(queue: string, job: LoggedJob, run: () => Promise<T>): Promise<T> {
  const data = job.data;
  const taskId = [data.taskId, data.campaignId, data.connectionId, data.eventId, job.id]
    .find((value): value is string => typeof value === 'string' && Boolean(value));
  const log = async (error: unknown) => recordTaskFailure({
    source: `worker:${queue}`, taskId: taskId ?? 'unknown',
    workspaceId: typeof data.workspaceId === 'string' ? data.workspaceId : undefined,
    error, details: { queue, jobId: job.id },
  });
  try {
    const result = await run();
    const outcome = result && typeof result === 'object' ? result as Record<string, unknown> : {};
    // Other workers persist their terminal state through database failure triggers.
    if ((queue === 'order-sync' || queue === 'material-processing') && outcome.action === 'failed') {
      await log(outcome.reason ?? 'Worker returned a failed result');
    }
    return result;
  } catch (error) {
    await log(error);
    throw error;
  }
}
