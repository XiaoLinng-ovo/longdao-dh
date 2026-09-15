import { withTransaction } from '../postgres.js';
import {
  insertOutboxEvent,
  type OutboxEventInput,
} from '../outbox/index.js';
import { getQueue } from './queues.js';
import { isRedisConfigured } from '../redis.js';

export async function enqueueOutboxEvent(input: OutboxEventInput) {
  return withTransaction(async (client) => {
    const event = await insertOutboxEvent(client, input);

    if (isRedisConfigured()) {
      try {
        await getQueue('outbox-dispatch')?.add(
          'dispatch-outbox-event',
          {
            eventId: event.id,
            workspaceId: event.workspaceId,
            topic: event.topic,
            eventType: event.eventType,
            payload: event.payload ?? {},
          },
          { jobId: event.id },
        );
      } catch (error) {
        // The outbox row is durable. Replay can queue it later when Redis recovers.
      }
    }

    return event;
  });
}
