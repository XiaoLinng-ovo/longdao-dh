import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { getPlatformAdapterForWorkspace } from '../infrastructure/platform-adapters/index.js';
import { materializeOrdersAndAttribution, type OrderSyncResult } from './order-sync.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';
import { resolveDouyinMarketingRuntimeConfig } from './settings/api-credentials.js';

/**
 * 平台订单同步编排。
 *
 * 与 platform-sync-materializer 一样，外部平台调用必须在数据库事务之外，
 * 拉到的订单再在单个事务内幂等落库并完成自动归因；只有提交成功才推进
 * order_sync_cursor，失败时游标保持不动，保证下一次同步可以重放。
 */

export type OrderSyncContext = {
  id: string;
  platformCode: string;
  authState: string;
  status: string;
  platformAuthorized: boolean;
  cursor: string | null;
  orderSyncedAt: string | null;
};

export async function loadOrderSyncContext(connectionId: string, workspaceId: string): Promise<OrderSyncContext> {
  const result = await query<OrderSyncContext>(
    `SELECT pc.id,
            pc.platform_code AS "platformCode",
            pc.auth_state AS "authState",
            pc.status,
            (pc.status='active' AND pc.auth_state='authorized') AS "platformAuthorized",
            pc.order_sync_cursor AS "cursor",
            pc.order_synced_at::text AS "orderSyncedAt"
       FROM platform_connections pc
      WHERE pc.id=$1 AND pc.workspace_id=$2`,
    [connectionId, workspaceId],
  );
  const row = result?.rows[0];
  if (!row) throw new HttpError(404, 'PLATFORM_CONNECTION_NOT_FOUND');
  return row;
}

export type OrderSyncOutcome = {
  connectionId: string;
  platformCode: string;
  cursor: string | null;
  hasMore: boolean;
  result: OrderSyncResult;
};

export async function syncOrdersForConnection(input: {
  connectionId: string;
  workspaceId: string;
  requestId?: string | null;
}): Promise<OrderSyncOutcome> {
  const context = await loadOrderSyncContext(input.connectionId, input.workspaceId);
  if (!context.platformAuthorized) throw new HttpError(409, 'CONNECTION_NOT_AUTHORIZED');

  const adapter = await getPlatformAdapterForWorkspace(input.workspaceId, context.platformCode);
  const credentialConfig = context.platformCode === 'douyin'
    ? await resolveDouyinMarketingRuntimeConfig(input.workspaceId)
    : null;
  const orders = await adapter.syncOrders({
    cursor: context.cursor ?? undefined,
    updatedSince: context.orderSyncedAt ?? undefined,
    requestId: input.requestId ?? undefined,
    ...(credentialConfig?.enabled ? {
      credentials: {
        baseUrl: credentialConfig.baseUrl,
        appId: credentialConfig.appId,
        secret: credentialConfig.secret,
        accessToken: credentialConfig.accessToken,
        advertiserId: credentialConfig.advertiserId,
        redirectUri: credentialConfig.redirectUri,
      },
    } : {}),
  });

  const { outcome, outboxEvent } = await withTransaction(async (client) => {
    const result = await materializeOrdersAndAttribution(client, {
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      platformCode: context.platformCode,
      orders,
    });

    const cursor = orders.cursor ?? context.cursor ?? null;
    const updated = await client.query(
      `UPDATE platform_connections
          SET order_sync_cursor=$3,
              order_synced_at=now(),
              last_sync_at=now(),
              last_error=NULL,
              metadata=metadata || $4::jsonb,
              updated_at=now()
        WHERE id=$1 AND workspace_id=$2
        RETURNING id`,
      [
        input.connectionId,
        input.workspaceId,
        cursor,
        JSON.stringify({ lastOrderSync: result, lastOrderSyncAt: new Date().toISOString() }),
      ],
    );
    if (!updated.rowCount) throw new HttpError(404, 'PLATFORM_CONNECTION_NOT_FOUND');

    const event = await insertOutboxEvent(client, {
      workspaceId: input.workspaceId,
      topic: outboxTopics.platformConnections,
      eventType: outboxEventTypes.ordersSynced,
      idempotencyKey: outboxIdempotencyKey('platform.orders.synced', input.connectionId, cursor, result.received),
      payload: {
        connectionId: input.connectionId,
        platformCode: context.platformCode,
        cursor,
        result,
      },
    });
    return {
      outcome: {
        connectionId: input.connectionId,
        platformCode: context.platformCode,
        cursor,
        hasMore: orders.hasMore === true,
        result,
      } satisfies OrderSyncOutcome,
      outboxEvent: event,
    };
  });

  return outcome;
}

/** 便于测试与本地降级：不经过队列直接执行一次订单同步。 */
export async function persistOrderSyncFailure(connectionId: string, workspaceId: string, message: string): Promise<void> {
  await query(
    `UPDATE platform_connections
        SET last_error=$3, updated_at=now()
      WHERE id=$1 AND workspace_id=$2`,
    [connectionId, workspaceId, message.slice(0, 500)],
  );
}

export type { PoolClient };
