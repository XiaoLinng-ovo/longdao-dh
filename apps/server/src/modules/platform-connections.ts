import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { getPlatformAdapterForWorkspace } from '../infrastructure/platform-adapters/index.js';
import { ok } from '../types.js';
import { isRedisConfigured } from '../infrastructure/redis.js';
import { getQueue } from '../infrastructure/jobs/queues.js';
import { materializePlatformSync } from './platform-sync-materializer.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';
import { publishOutboxEvent } from '../infrastructure/jobs/outbox.js';
import { syncOrdersForConnection } from './order-sync-service.js';
import { resolveDouyinMarketingRuntimeConfig } from './settings/api-credentials.js';
import type { PlatformAdapterContext } from '../infrastructure/platform-adapters/types.js';

const connectionFields = `pc.id, pc.workspace_id AS "workspaceId", pc.source_platform_id AS "sourcePlatformId",
  pc.platform_code AS "platformCode", pc.display_name AS "displayName", pc.status,
  pc.auth_state AS "authState", pc.encrypted_credential_ref AS "encryptedCredentialRef",
  pc.credential_expires_at AS "credentialExpiresAt", pc.last_sync_at AS "lastSyncAt",
  pc.last_error AS "lastError", pc.metadata, sp.capabilities, pc.created_at AS "createdAt", pc.updated_at AS "updatedAt"`;

const from = `FROM platform_connections pc JOIN source_platforms sp ON sp.id = pc.source_platform_id`;

type CreateConnectionBody = {
  platformCode: string;
  displayName: string;
  metadata?: Record<string, unknown>;
};

const createSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['platformCode', 'displayName'],
  properties: {
    platformCode: { type: 'string', minLength: 1, maxLength: 64 },
    displayName: { type: 'string', minLength: 1, maxLength: 120 },
    metadata: { type: 'object' },
  },
};

async function adapterContextFor(workspaceId: string, platformCode: string): Promise<PlatformAdapterContext | undefined> {
  if (platformCode !== 'douyin') return undefined;
  const config = await resolveDouyinMarketingRuntimeConfig(workspaceId);
  if (!config.enabled) return undefined;
  return {
    credentials: {
      baseUrl: config.baseUrl,
      appId: config.appId,
      secret: config.secret,
      accessToken: config.accessToken,
      advertiserId: config.advertiserId,
      redirectUri: config.redirectUri,
    },
  };
}

export async function registerPlatformConnectionRoutes(app: FastifyInstance) {
  // Selected Alliance credentials are managed exclusively through workspace OAuth.
  app.addHook('preHandler', async (request) => {
    const route = request.routeOptions.url ?? '';
    if (!route.startsWith('/api/v1/platform-connections')) return;
    const body = request.body as { platformCode?: unknown } | undefined;
    if (request.method === 'POST' && route === '/api/v1/platform-connections'
      && typeof body?.platformCode === 'string' && body.platformCode.trim().toLowerCase() === 'buyin_selected_alliance') {
      throw new HttpError(409, 'USE_BUYIN_CONNECTION_API');
    }
    const id = (request.params as { id?: string })?.id;
    if (!id || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
    const user = await workspaceUser(request);
    const found = await query(`SELECT 1 FROM platform_connections WHERE id=$1 AND workspace_id=$2 AND platform_code='buyin_selected_alliance'`, [id, user.workspaceId]);
    if (found?.rowCount) throw new HttpError(404, 'PLATFORM_CONNECTION_NOT_FOUND');
  });
  app.get<{ Querystring: { page: number; pageSize: number; status?: string; platformCode?: string } }>('/api/v1/platform-connections', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...pageProperties,
          status: { type: 'string', enum: ['active', 'revoked', 'expired'] },
          platformCode: { type: 'string', maxLength: 64 },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, status, platformCode } = request.query;
    const values = [user.workspaceId, status ?? null, platformCode ?? null];
    const where = `WHERE pc.workspace_id=$1 AND pc.platform_code<>'buyin_selected_alliance' AND ($2::text IS NULL OR pc.status=$2) AND ($3::text IS NULL OR pc.platform_code=$3)`;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query(`SELECT count(*) ${from} ${where}`, values);
      const rows = await client.query(`SELECT ${connectionFields} ${from} ${where} ORDER BY pc.updated_at DESC, pc.id DESC LIMIT $4 OFFSET $5`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: CreateConnectionBody }>('/api/v1/platform-connections', {
    schema: { body: createSchema },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const platform = await client.query("SELECT id, code FROM source_platforms WHERE code=$1 AND status='active'", [body.platformCode.trim()]);
      if (!platform.rows[0]) throw new HttpError(400, 'UNSUPPORTED_PLATFORM');
      const result = await client.query(
        `INSERT INTO platform_connections (workspace_id, source_platform_id, platform_code, display_name, metadata)
         VALUES($1,$2,$3,$4,$5::jsonb)
         RETURNING ${connectionFields}`,
        [user.workspaceId, platform.rows[0].id, body.platformCode.trim(), body.displayName.trim(), JSON.stringify(body.metadata ?? {})],
      );
      const row = result.rows[0];
      await audit(client, user.workspaceId, user.id, 'platform_connection.create', 'platform_connection', row.id, request.requestId);
      return row;
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.post<{ Params: { id: string } }>('/api/v1/platform-connections/:id/authorize', {
    schema: { params: idParams },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    return withConnectionLifecycleCommand(request.params.id, user.workspaceId, request.requestId, user.id, request, async (client, row) => {
      const adapter = await getPlatformAdapterForWorkspace(user.workspaceId, row.platformCode);
      const result = await adapter.authorize(await adapterContextFor(user.workspaceId, row.platformCode));
      const updated = await client.query(
        `UPDATE platform_connections
            SET status='active', auth_state='authorizing', updated_at=now(), last_error=NULL
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${connectionFields}`,
        [row.id, user.workspaceId],
      );
      await audit(client, user.workspaceId, user.id, 'platform_connection.authorize', 'platform_connection', row.id, request.requestId);
      return { connection: updated.rows[0], authorization: result };
    });
  });

  app.post<{ Params: { id: string } }>('/api/v1/platform-connections/:id/refresh-authorized', {
    schema: { params: idParams },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    return withConnectionLifecycleCommand(request.params.id, user.workspaceId, request.requestId, user.id, request, async (client, row) => {
      const adapter = await getPlatformAdapterForWorkspace(user.workspaceId, row.platformCode);
      await adapter.refreshAuthorization(await adapterContextFor(user.workspaceId, row.platformCode));
      const updated = await client.query(
        `UPDATE platform_connections
            SET auth_state='authorized', status='active', last_error=NULL, updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${connectionFields}`,
        [row.id, user.workspaceId],
      );
      await audit(client, user.workspaceId, user.id, 'platform_connection.refresh', 'platform_connection', row.id, request.requestId);
      return updated.rows[0];
    });
  });

  app.post<{ Params: { id: string } }>('/api/v1/platform-connections/:id/revoke', {
    schema: { params: idParams },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    return withConnectionLifecycleCommand(request.params.id, user.workspaceId, request.requestId, user.id, request, async (client, row) => {
      const updated = await client.query(
        `UPDATE platform_connections
            SET status='revoked', auth_state='revoked', encrypted_credential_ref=NULL, credential_expires_at=NULL, updated_at=now()
          WHERE id=$1 AND workspace_id=$2
          RETURNING ${connectionFields}`,
        [row.id, user.workspaceId],
      );
      await audit(client, user.workspaceId, user.id, 'platform_connection.revoke', 'platform_connection', row.id, request.requestId);
      return updated.rows[0];
    });
  });

  app.post<{ Params: { id: string } }>('/api/v1/platform-connections/:id/sync', {
    schema: { params: idParams },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);

    // 先在只读事务内校验连接归属与授权状态，平台调用放在事务外，
    // 避免外部 I/O 占用数据库事务与连接。
    const connection = await withTransaction(async (client) => {
      const result = await client.query(
        `SELECT pc.platform_code AS "platformCode", pc.auth_state AS "authState"
           FROM platform_connections pc
          WHERE pc.id=$1 AND pc.workspace_id=$2
          FOR SHARE`,
        [request.params.id, user.workspaceId],
      );
      const row = result.rows[0];
      if (!row) throw new HttpError(404, 'PLATFORM_CONNECTION_NOT_FOUND');
      if (row.authState !== 'authorized') throw new HttpError(409, 'CONNECTION_NOT_AUTHORIZED');
      return row as { platformCode: string; authState: string };
    });

    const adapter = await getPlatformAdapterForWorkspace(user.workspaceId, connection.platformCode);
    const adapterContext = await adapterContextFor(user.workspaceId, connection.platformCode);
    const products = await adapter.syncProducts(adapterContext);
    const materials = await adapter.syncMaterials(adapterContext);
    const metrics = await adapter.syncMetrics(adapterContext);

    const { outcome, outboxEvent } = await withTransaction(async (client) => {
      // 平台同步必须落真实明细，只写 metadata 计数等于假装同步成功。
      const materialized = await materializePlatformSync(client, {
        workspaceId: user.workspaceId,
        connectionId: request.params.id,
        platformCode: connection.platformCode,
        products,
        materials,
        metrics,
      });
      await client.query(
        `UPDATE platform_connections
            SET metadata=metadata || $3::jsonb, last_sync_at=now(), last_error=NULL, updated_at=now()
          WHERE id=$1 AND workspace_id=$2`,
        [request.params.id, user.workspaceId, JSON.stringify({
          lastSyncProducts: materialized.products.imported,
          lastSyncMaterials: materialized.materials.imported,
          lastSyncMetrics: materialized.metrics.imported,
          lastSyncDetail: materialized,
        })],
      );
      const updated = await client.query(`SELECT ${connectionFields} ${from} WHERE pc.id=$1 AND pc.workspace_id=$2`, [request.params.id, user.workspaceId]);
      await audit(client, user.workspaceId, user.id, 'platform_connection.sync', 'platform_connection', request.params.id, request.requestId);
      const outboxEvent = await insertOutboxEvent(client, {
        workspaceId: user.workspaceId,
        topic: outboxTopics.platformConnections,
        eventType: outboxEventTypes.platformSyncCompleted,
        idempotencyKey: outboxIdempotencyKey('platform.sync.completed', request.params.id, materialized.metrics.periodStart, materialized.metrics.periodEnd),
        payload: {
          connectionId: request.params.id,
          platformCode: connection.platformCode,
          products: materialized.products,
          materials: materialized.materials,
          metrics: materialized.metrics,
        },
      });
      return { outcome: { connection: updated.rows[0], sync: { products, materials, metrics }, materialized }, outboxEvent };
    });
    // 事务已提交，事件此时才可见；投递失败不影响业务结果，由补偿扫描重投。
    await publishOutboxEvent(outboxEvent);
    return ok(request, outcome);
  });

  /**
   * 订单同步：拉取平台订单并自动归因。
   * 默认同步执行，保证本地未启用 Redis 时也能拿到真实结果；
   * query.async=true 时改为投递 BullMQ 队列。
   */
  app.post<{ Params: { id: string }; Querystring: { async?: string } }>('/api/v1/platform-connections/:id/orders/sync', {
    schema: {
      params: idParams,
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: { async: { type: 'string', enum: ['true', 'false'] } },
      },
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    if (request.query.async === 'true') {
      if (!isRedisConfigured()) throw new HttpError(503, 'SYNC_UNAVAILABLE', 'Redis is required for asynchronous order sync');
      const queue = getQueue('order-sync');
      if (!queue) throw new HttpError(503, 'SYNC_UNAVAILABLE', 'Redis is required for asynchronous order sync');
      const job = await queue.add('sync-orders', {
        workspaceId: user.workspaceId,
        connectionId: request.params.id,
      }, { jobId: `order-sync:${request.params.id}` });
      reply.code(202);
      return ok(request, { accepted: true, jobId: job.id, connectionId: request.params.id });
    }

    const outcome = await syncOrdersForConnection({
      connectionId: request.params.id,
      workspaceId: user.workspaceId,
      requestId: request.requestId,
    });
    await withTransaction(async (client) => {
      await audit(client, user.workspaceId, user.id, 'platform_connection.sync_orders', 'platform_connection', request.params.id, request.requestId);
    });
    return ok(request, outcome);
  });

  app.get<{ Params: { id: string } }>('/api/v1/platform-connections/:id/sync-status', {
    schema: { params: idParams },
  }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(
      `SELECT pc.id, pc.platform_code AS "platformCode", pc.auth_state AS "authState", pc.last_sync_at AS "lastSyncAt", pc.last_error AS "lastError", sp.capabilities
         FROM platform_connections pc JOIN source_platforms sp ON sp.id = pc.source_platform_id
        WHERE pc.id=$1 AND pc.workspace_id=$2`,
      [request.params.id, user.workspaceId],
    );
    if (!result?.rows[0]) throw new HttpError(404, 'PLATFORM_CONNECTION_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  app.post<{ Params: { id: string } }>('/api/v1/platform-connections/:id/sync-materials', { schema: { params: idParams } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    if (!isRedisConfigured()) throw new HttpError(503, 'SYNC_UNAVAILABLE', 'Redis is required for asynchronous material processing');
    const queue = getQueue('material-processing');
    if (!queue) throw new HttpError(503, 'SYNC_UNAVAILABLE', 'Redis is required for asynchronous material processing');
    const outcome = await withTransaction(async (client) => {
      const found = await client.query(`SELECT pc.platform_code AS "platformCode", pc.auth_state AS "authState" FROM platform_connections pc WHERE pc.id=$1 AND pc.workspace_id=$2 FOR SHARE`, [request.params.id, user.workspaceId]);
      const row = found.rows[0];
      if (!row) throw new HttpError(404, 'PLATFORM_CONNECTION_NOT_FOUND');
      if (row.authState !== 'authorized') throw new HttpError(409, 'CONNECTION_NOT_AUTHORIZED');
      const job = await queue.add('sync-materials', {
        workspaceId: user.workspaceId,
        platformCode: row.platformCode,
        connectionId: request.params.id,
      }, { jobId: `material-processing:${request.params.id}` });
      await audit(client, user.workspaceId, user.id, 'platform_connection.sync_materials', 'platform_connection', request.params.id, request.requestId);
      return { accepted: true, jobId: job.id, connectionId: request.params.id, platformCode: row.platformCode };
    });
    reply.code(202);
    return ok(request, outcome);
  });
}

type ConnectionLifecycleRow = { id: string; platformCode: string; status: string; authState: string };

async function withConnectionLifecycleCommand<T>(
  id: string,
  workspaceId: string,
  requestId: string,
  actorUserId: string,
  request: import('fastify').FastifyRequest,
  command: (client: import('pg').PoolClient, row: ConnectionLifecycleRow) => Promise<T>,
) {
  const outcome = await withTransaction(async (client) => {
    const result = await client.query(
      `SELECT id, platform_code AS "platformCode", status, auth_state AS "authState"
         FROM platform_connections
        WHERE id=$1 AND workspace_id=$2
        FOR UPDATE`,
      [id, workspaceId],
    );
    const row = result.rows[0];
    if (!row) throw new HttpError(404, 'PLATFORM_CONNECTION_NOT_FOUND');
    return command(client, row);
  });
  return ok(request, outcome);
}
