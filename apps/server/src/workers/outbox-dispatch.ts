import type { Job } from 'bullmq';
import {deliverAppealNotification} from '../modules/generation-appeals.js';
import { repairResourceGenerationEvent } from '../modules/resource-center-recovery.js';
import { outboxTopics, outboxEventTypes } from '../infrastructure/outbox/events.js';
import { isDatabaseConfigured, withTransaction } from '../infrastructure/postgres.js';
import {
  getOutboxEvent,
  markOutboxEventFailed,
  markOutboxEventPublished,
} from '../infrastructure/outbox/index.js';
import type { OutboxEvent } from '../infrastructure/outbox/index.js';
import { query } from '../infrastructure/postgres.js';
import { enqueueGenerationTask } from '../infrastructure/jobs/generation.js';

export type OutboxDispatchPayload = {
  eventId?: unknown;
  workspaceId?: unknown;
};

export type OutboxHandler = (event: OutboxEvent) => Promise<void | { action: 'published' | 'deferred' | 'dead' }>;

/**
 * 下游处理器注册表。
 *
 * 没有注册处理器的主题只做“已消费”标记：事件本身是业务写入的可靠凭据，
 * 后续接入分析、通知、归因等服务时再注册对应处理器即可，不影响主链路。
 */
const handlers = new Map<string, OutboxHandler>();
handlers.set('appeal-notifications:appeal.updated',deliverAppealNotification);
handlers.set(outboxTopics.resourceCenter+':'+outboxEventTypes.resourceGenerationIndexRequested,async event=>{
  const status=await repairResourceGenerationEvent(event.workspaceId,event.id);
  // This projection owns its retries and status transitions, including Redis-free recovery.
  return {action:status==='repaired' || status==='skipped' ? 'published' : status==='dead' ? 'dead' : 'deferred'};
});
handlers.set('generation-tasks:generation.requested', async event => {
  const taskId = event.payload?.taskId;
  if (typeof taskId !== 'string') throw new Error('Generation outbox taskId required');
  const task = (await query<{ id: string; workspaceId: string; type: string; retryCount: number; executionRecoveries: number; provider: string | null; model: string | null; promptVersion: string | null }>(
    `SELECT id,workspace_id AS "workspaceId",task_type AS type,retry_count AS "retryCount",execution_recoveries AS "executionRecoveries",provider,model,prompt_version AS "promptVersion"
     FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='queued'
       AND NOT EXISTS(SELECT 1 FROM fission_batch_tasks bt WHERE bt.task_id=generation_tasks.id AND NOT bt.dispatched)`, [taskId, event.workspaceId]))?.rows[0];
  if (task) await enqueueGenerationTask(task);
});

export function registerOutboxHandler(topic: string, eventType: string, handler: OutboxHandler): void {
  handlers.set(`${topic}:${eventType}`, handler);
}

export function registeredOutboxHandlerKeys(): string[] {
  return [...handlers.keys()].sort();
}

export async function processOutboxDispatchJob(job: Job<OutboxDispatchPayload>) {
  const eventId = typeof job.data.eventId === 'string' ? job.data.eventId : undefined;
  const workspaceId = typeof job.data.workspaceId === 'string' ? job.data.workspaceId : undefined;

  if (!eventId || !workspaceId) {
    await job.log('invalid outbox dispatch payload: eventId and workspaceId are required');
    return { action: 'invalid_payload' as const, reason: 'eventId and workspaceId are required' };
  }

  if (!isDatabaseConfigured()) {
    await job.log('outbox dispatch skipped: DATABASE_NOT_CONFIGURED');
    return { action: 'skipped' as const, eventId, reason: 'DATABASE_NOT_CONFIGURED' };
  }

  const event = await getOutboxEvent(eventId, workspaceId);
  if (!event) {
    await job.log(`outbox event ${eventId} not found; nothing to dispatch`);
    return { action: 'not_found' as const, eventId };
  }
  if (event.status === 'published') {
    return { action: 'already_published' as const, eventId };
  }

  try {
    const handler = handlers.get(`${event.topic}:${event.eventType}`);
    const disposition = handler ? await handler(event) : undefined;
    if (disposition) {
      if (disposition.action === 'published') await job.updateProgress(100);
      return {action:disposition.action,eventId:event.id,topic:event.topic,eventType:event.eventType,handled:true};
    }
    await withTransaction(async (client) => {
      await markOutboxEventPublished(client, event.id, event.workspaceId);
    });
    await job.updateProgress(100);
    return {
      action: 'published' as const,
      eventId: event.id,
      topic: event.topic,
      eventType: event.eventType,
      handled: Boolean(handler),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markOutboxEventFailed(event.id, event.workspaceId, message, {
      maxAttempts: 5,
      backoffMs: 30_000,
    });
    await job.log(`outbox event ${event.id} dispatch failed: ${message}`);
    throw error;
  }
}
