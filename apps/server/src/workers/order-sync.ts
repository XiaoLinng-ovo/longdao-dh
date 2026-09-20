import type { Job } from 'bullmq';
import { isDatabaseConfigured } from '../infrastructure/postgres.js';
import { persistOrderSyncFailure, syncOrdersForConnection } from '../modules/order-sync-service.js';

export type OrderSyncPayload = {
  connectionId?: unknown;
  workspaceId?: unknown;
};

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export async function processOrderSyncJob(job: Job<OrderSyncPayload>) {
  const connectionId = nonEmptyString(job.data.connectionId) ? job.data.connectionId : undefined;
  const workspaceId = nonEmptyString(job.data.workspaceId) ? job.data.workspaceId : undefined;

  if (!connectionId || !workspaceId) {
    return { action: 'invalid_payload' as const, reason: 'connectionId and workspaceId are required' };
  }

  if (!isDatabaseConfigured()) {
    return { action: 'skipped' as const, connectionId, workspaceId, reason: 'database not configured' };
  }

  await job.updateProgress(10);
  try {
    const outcome = await syncOrdersForConnection({ connectionId, workspaceId });
    await job.updateProgress(100);
    await job.log(`orders synced for connection ${connectionId}: received=${outcome.result.received} attributed=${outcome.result.attributed}`);
    return { action: 'succeeded' as const, ...outcome };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await persistOrderSyncFailure(connectionId, workspaceId, message);
    } catch {
      // 保留原始错误信息
    }
    await job.log(`order sync failed for connection ${connectionId}: ${message}`);
    return { action: 'failed' as const, connectionId, workspaceId, reason: message };
  }
}
