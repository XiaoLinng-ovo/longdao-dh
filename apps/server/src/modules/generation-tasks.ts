import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, workerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { isRedisConfigured } from '../infrastructure/redis.js';
import { getQueue } from '../infrastructure/jobs/queues.js';
import { processGenerationJob } from '../workers/generation.js';
import { ok } from '../types.js';
import { generationTaskTypes, taskStatuses, taskTransition, type TaskStatus, type TaskCommand } from './generation-state.js';
import { clampProgress, normalizeTimeout, normalizeMaxRetries } from './generation-controls.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';
import { publishOutboxEvent } from '../infrastructure/jobs/outbox.js';
import { getGenerationDefaults } from './settings/service.js';

const fields = `id, workspace_id AS "workspaceId", task_type AS type, status, progress,
  idempotency_key AS "idempotencyKey", product_id AS "productId", video_id AS "videoId",
  input_asset_id AS "inputAssetId", output_asset_id AS "outputAssetId", parameters,
  provider, model, prompt_version AS "promptVersion",
  provider_request_id AS "providerRequestId", provider_result AS "providerResult",
  cost_amount AS "costAmount", cost_currency AS "costCurrency",
  created_by AS "createdBy", retry_count AS "retryCount",
  timeout_seconds AS "timeoutSeconds", max_retries AS "maxRetries",
  error_code AS "errorCode", error_message AS "errorMessage", created_at AS "createdAt", updated_at AS "updatedAt"`;

type CreateTask = { type: string; inputAssetId?: string; productId?: string; videoId?: string; idempotencyKey: string; parameters?: Record<string, unknown>; async?: boolean; provider?: string; model?: string; promptVersion?: string; timeoutSeconds?: number; maxRetries?: number };
type ListQuery = { page: number; pageSize: number; status?: string; statuses?: string; type?: string };

const bodySchema = {
  type: 'object', additionalProperties: false,
  properties: {
    outputAssetId: uuidSchema,
    errorCode: { type: 'string', minLength: 1, maxLength: 80 },
    errorMessage: { type: 'string', maxLength: 500 },
    provider: { type: 'string', maxLength: 120 },
    model: { type: 'string', maxLength: 120 },
    promptVersion: { type: 'string', maxLength: 120 },
  },
};

const roleFor = (command: TaskCommand): string[] =>
  command === 'cancel' || command === 'retry' ? writerRoles : workerRoles;

export async function registerGenerationTaskRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateTask }>('/api/v1/generation-tasks', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['type', 'idempotencyKey'], properties: {
      type: { type: 'string', enum: [...generationTaskTypes] }, idempotencyKey: { type: 'string', minLength: 1, maxLength: 128, pattern: '.*\\S.*' },
      inputAssetId: uuidSchema, productId: uuidSchema, videoId: uuidSchema, parameters: { type: 'object' }, async: { type: 'boolean', default: false }, provider: { type: 'string', maxLength: 120 }, model: { type: 'string', maxLength: 120 }, promptVersion: { type: 'string', maxLength: 120 }, timeoutSeconds: { type: 'integer', minimum: 1, maximum: 86400 }, maxRetries: { type: 'integer', minimum: 0, maximum: 20 },
    },
  } } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    if (body.type === 'batch-fission') {
      const defaults = await getGenerationDefaults(user.workspaceId);
      const requested = Number(body.parameters?.count ?? 1);
      if (Number.isFinite(requested) && requested > defaults.maxFissionCount) {
        throw new HttpError(
          400,
          'FISSION_COUNT_EXCEEDS_LIMIT',
          `当前设置最多允许 ${defaults.maxFissionCount} 条裂变素材`,
        );
      }
    }
    const parameters = JSON.stringify(body.parameters ?? {});
    const timeoutSeconds = normalizeTimeout(body.timeoutSeconds);
    const maxRetries = normalizeMaxRetries(body.maxRetries);
    let effectiveProductId = body.productId ?? null;
    let outcome = await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [user.workspaceId + ':' + body.idempotencyKey]);
      const existing = await client.query(`SELECT ${fields}, (task_type=$3 AND input_asset_id IS NOT DISTINCT FROM $4::uuid
        AND product_id IS NOT DISTINCT FROM $5::uuid AND video_id IS NOT DISTINCT FROM $6::uuid
        AND parameters=$7::jsonb) AS matches FROM generation_tasks WHERE workspace_id=$1 AND idempotency_key=$2`,
        [user.workspaceId, body.idempotencyKey, body.type, body.inputAssetId ?? null, body.productId ?? null, body.videoId ?? null, parameters]);
      if (existing.rows[0]) {
        const { matches, ...task } = existing.rows[0];
        if (!matches) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
        return { task, created: false };
      }
      if (body.productId && !(await client.query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.productId])).rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      if (body.inputAssetId && !(await client.query("SELECT 1 FROM assets WHERE workspace_id=$1 AND id=$2 AND status='ready' AND deleted_at IS NULL FOR SHARE", [user.workspaceId, body.inputAssetId])).rowCount) throw new HttpError(404, 'ASSET_NOT_FOUND');
      if (body.videoId) {
        const video = await client.query(`SELECT v.product_id FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
          WHERE v.workspace_id=$1 AND v.id=$2 AND v.review_status='approved' AND a.status='ready' AND a.deleted_at IS NULL FOR SHARE OF v,a`, [user.workspaceId, body.videoId]);
        if (!video.rowCount) throw new HttpError(404, 'VIDEO_NOT_AVAILABLE');
        if (body.productId && video.rows[0].product_id !== body.productId) {
          // Recommended fallback materials may come from another catalog item.
          // Resolve to the source material's product so the generation chain stays consistent.
          effectiveProductId = video.rows[0].product_id ?? null;
        }
      }
      const result = await client.query(`INSERT INTO generation_tasks(workspace_id,input_asset_id,task_type,product_id,video_id,idempotency_key,parameters,provider,model,prompt_version,timeout_seconds,max_retries,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13) RETURNING ${fields}`,
        [user.workspaceId, body.inputAssetId ?? null, body.type, effectiveProductId, body.videoId ?? null, body.idempotencyKey, parameters, body.provider ?? null, body.model ?? null, body.promptVersion ?? null, timeoutSeconds, maxRetries, user.id]);
      const task = result.rows[0];
      await client.query("INSERT INTO generation_task_events(task_id,actor_user_id,action,to_status) VALUES($1,$2,'created','queued')", [task.id, user.id]);
      await audit(client, user.workspaceId, user.id, 'task.create', 'generation_task', task.id, request.requestId);
      return { task, created: true };
    });
    if (body.async === true && outcome.created) {
      if (!isRedisConfigured()) {
        await processGenerationJob({
          data: {
            taskId: outcome.task.id,
            workspaceId: user.workspaceId,
            jobType: body.type,
            provider: body.provider ?? null,
            model: body.model ?? null,
            promptVersion: body.promptVersion ?? null,
          },
          log: async () => undefined,
          updateProgress: async () => undefined,
        } as never);
        const refreshed = await query(`SELECT ${fields} FROM generation_tasks WHERE id=$1 AND workspace_id=$2`, [outcome.task.id, user.workspaceId]);
        outcome = { task: refreshed?.rows[0] ?? outcome.task, created: outcome.created };
      } else {
        const queue = getQueue('generation');
        if (!queue) throw new HttpError(503, 'ASYNC_UNAVAILABLE');
        try {
          await queue.add('generation', { taskId: outcome.task.id, workspaceId: user.workspaceId, jobType: body.type, provider: body.provider ?? null, model: body.model ?? null, promptVersion: body.promptVersion ?? null }, { jobId: `generation-task:${outcome.task.id}` });
        } catch {
          throw new HttpError(503, 'ASYNC_UNAVAILABLE');
        }
      }
    }
    reply.code(outcome.created ? 201 : 200);
    return ok(request, outcome.task);
  });

  app.get<{ Querystring: ListQuery }>('/api/v1/generation-tasks', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties, status: { type: 'string', enum: [...taskStatuses] }, statuses: { type: 'string' }, type: { type: 'string', enum: [...generationTaskTypes] } } } } }, async (request) => {
    const user = await workspaceUser(request);
    const { page, pageSize, status, statuses, type } = request.query;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const normalizedStatuses = statuses
        ? statuses.split(',').map((item) => item.trim()).filter(Boolean)
        : status
          ? [status]
          : null;
      const statusFilter = normalizedStatuses?.length ? 'AND status=ANY($2::text[])' : 'AND ($2::text IS NULL OR status=$2)';
      const values = [user.workspaceId, normalizedStatuses ?? status ?? null];
      const count = await client.query(`SELECT count(*) FROM generation_tasks WHERE workspace_id=$1 ${statusFilter}`, values);
      const rows = await client.query(`SELECT ${fields} FROM generation_tasks WHERE workspace_id=$1 ${statusFilter} ORDER BY created_at DESC,id DESC LIMIT $3 OFFSET $4`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/generation-tasks/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${fields} FROM generation_tasks WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'TASK_NOT_FOUND');
    return ok(request, result.rows[0]);
  });

  app.get<{ Params: { id: string } }>('/api/v1/generation-tasks/:id/versions', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const task = await query('SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2', [request.params.id, user.workspaceId]);
    if (!task?.rows[0]) throw new HttpError(404, 'TASK_NOT_FOUND');
    const result = await query(`SELECT id, task_id AS "taskId", version, origin, provider, model,
      prompt_version AS "promptVersion", input_asset_ids AS "inputAssetIds", output_asset_ids AS "outputAssetIds",
      parameters, cost, created_by AS "createdBy", created_at AS "createdAt"
      FROM generation_versions
      WHERE task_id=$1 AND workspace_id=$2
      ORDER BY version DESC`, [request.params.id, user.workspaceId]);
    return ok(request, result?.rows ?? []);
  });

  app.post<{ Params: { id: string }; Body: { parameters: Record<string, unknown>; provider?: string; model?: string; promptVersion?: string; inputAssetIds?: string[]; outputAssetIds?: string[]; cost?: number } }>('/api/v1/generation-tasks/:id/versions', { schema: { params: idParams, body: {
    type: 'object', additionalProperties: false, required: ['parameters'], properties: {
      parameters: { type: 'object' },
      provider: { type: 'string', maxLength: 120 },
      model: { type: 'string', maxLength: 120 },
      promptVersion: { type: 'string', maxLength: 120 },
      inputAssetIds: { type: 'array', maxItems: 100, items: uuidSchema },
      outputAssetIds: { type: 'array', maxItems: 100, items: uuidSchema },
      cost: { type: 'number', minimum: 0 },
    },
  } } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const created = await withTransaction(async (client) => {
      const found = await client.query(`SELECT ${fields} FROM generation_tasks WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [request.params.id, user.workspaceId]);
      const task = found.rows[0];
      if (!task) throw new HttpError(404, 'TASK_NOT_FOUND');
      if (task.status !== 'succeeded') throw new HttpError(409, 'TASK_NOT_SUCCEEDED', 'manual edits can only be versioned against a succeeded task');
      const versionRow = await client.query<{ nextVersion: number }>('SELECT coalesce(max(version), 0)::int AS "nextVersion" FROM generation_versions WHERE task_id=$1', [task.id]);
      const version = (versionRow.rows[0]?.nextVersion ?? 0) + 1;
      const inputAssetIds = request.body.inputAssetIds ?? (task.inputAssetId ? [task.inputAssetId] : []);
      const outputAssetIds = request.body.outputAssetIds ?? (task.outputAssetId ? [task.outputAssetId] : []);
      const result = await client.query(`INSERT INTO generation_versions
        (workspace_id, task_id, version, origin, provider, model, prompt_version, input_asset_ids, output_asset_ids, parameters, cost, created_by)
        VALUES($1,$2,$3,'manual-edit',$4,$5,$6,$7::uuid[],$8::uuid[],$9::jsonb,$10,$11)
        RETURNING id, task_id AS "taskId", version, origin, provider, model, prompt_version AS "promptVersion",
          input_asset_ids AS "inputAssetIds", output_asset_ids AS "outputAssetIds", parameters, cost,
          created_by AS "createdBy", created_at AS "createdAt"`,
        [user.workspaceId, task.id, version, request.body.provider ?? task.provider, request.body.model ?? task.model, request.body.promptVersion ?? task.promptVersion, inputAssetIds, outputAssetIds, JSON.stringify(request.body.parameters), request.body.cost ?? null, user.id]);
      await client.query("INSERT INTO generation_task_events(task_id,actor_user_id,action,from_status,to_status) VALUES($1,$2,'version.created',$3,$3)", [task.id, user.id, task.status]);
      await audit(client, user.workspaceId, user.id, 'task.version.create', 'generation_task', task.id, request.requestId);
      return result.rows[0];
    });
    return ok(request, created);
  });

  app.patch<{ Params: { id: string }; Body: { progress: number } }>('/api/v1/generation-tasks/:id/progress', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['progress'], properties: { progress: { type: 'number', minimum: 0, maximum: 100 } } } } }, async (request) => {
    const user = await workspaceUser(request, workerRoles);
    const progress = clampProgress(request.body.progress);
    const task = await withTransaction(async (client) => {
      const found = await client.query(`SELECT ${fields} FROM generation_tasks WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [request.params.id, user.workspaceId]);
      const current = found.rows[0];
      if (!current) throw new HttpError(404, 'TASK_NOT_FOUND');
      if (current.status !== 'running') throw new HttpError(409, 'INVALID_TRANSITION', 'progress can only be updated while running');
      const updated = await client.query(`UPDATE generation_tasks SET progress=$3, updated_at=now() WHERE id=$1 AND workspace_id=$2 RETURNING ${fields}`, [current.id, user.workspaceId, progress]);
      await audit(client, user.workspaceId, user.id, 'task.progress', 'generation_task', current.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, task);
  });

  for (const command of ['start', 'complete', 'fail', 'cancel', 'retry'] as const) {
    app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(`/api/v1/generation-tasks/:id/${command}`, { schema: { params: idParams, body: bodySchema } }, async (request) => {
      const user = await workspaceUser(request, roleFor(command as TaskCommand));
      const body = request.body ?? {};
      let committedEvent: Awaited<ReturnType<typeof insertOutboxEvent>> | undefined;
      const task = await withTransaction(async (client) => {
        const found = await client.query(`SELECT ${fields} FROM generation_tasks WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, [request.params.id, user.workspaceId]);
        const current = found.rows[0];
        if (!current) throw new HttpError(404, 'TASK_NOT_FOUND');
        const spec = taskTransition(current.status as TaskStatus, command as TaskCommand);
        if (!spec) throw new HttpError(409, 'INVALID_TRANSITION', `Task cannot move from ${current.status} for ${command}`);
        if (current.status === spec.to) return current;

        if (command === 'complete') {
          const outputAssetId = body.outputAssetId;
          if (typeof outputAssetId !== 'string') throw new HttpError(400, 'OUTPUT_ASSET_REQUIRED', 'outputAssetId is required to complete a task');
          const asset = await client.query("SELECT 1 FROM assets WHERE workspace_id=$1 AND id=$2 AND status='ready' AND deleted_at IS NULL", [user.workspaceId, outputAssetId]);
          if (!asset.rowCount) throw new HttpError(404, 'ASSET_NOT_FOUND');
        }
        if (command === 'fail' && typeof body.errorCode !== 'string') throw new HttpError(400, 'ERROR_CODE_REQUIRED', 'errorCode is required to fail a task');

        const outputAssetId = typeof body.outputAssetId === 'string' ? body.outputAssetId : null;
        const errorCode = typeof body.errorCode === 'string' ? body.errorCode : null;
        const errorMessage = typeof body.errorMessage === 'string' ? body.errorMessage : null;
        const provider = typeof body.provider === 'string' ? body.provider : current.provider;
        const model = typeof body.model === 'string' ? body.model : current.model;
        const promptVersion = typeof body.promptVersion === 'string' ? body.promptVersion : current.promptVersion;

        const updated = await client.query(`UPDATE generation_tasks SET status=$3, updated_at=now(),
          progress=CASE WHEN $3='succeeded' THEN 100 ELSE progress END,
          retry_count=retry_count + CASE WHEN $3='queued' THEN 1 ELSE 0 END,
          output_asset_id=CASE WHEN $3='succeeded' THEN $4::uuid ELSE output_asset_id END,
          provider=$5, model=$6, prompt_version=$7,
          error_code=CASE WHEN $3='failed' THEN $8 ELSE NULL END,
          error_message=CASE WHEN $3='failed' THEN $9 ELSE NULL END
          WHERE id=$1 AND workspace_id=$2 RETURNING ${fields}`,
          [current.id, user.workspaceId, spec.to, outputAssetId, provider, model, promptVersion, errorCode, errorMessage]);

        if (spec.to === 'succeeded' && outputAssetId) {
          const counted = await client.query('SELECT count(*) FROM generation_versions WHERE task_id=$1', [current.id]);
          const nextVersion = Number(counted.rows[0].count) + 1;
          const inputAssetIds = current.inputAssetId ? [current.inputAssetId] : [];
          await client.query(`INSERT INTO generation_versions (workspace_id, task_id, version, provider, model, prompt_version, input_asset_ids, output_asset_ids, parameters, created_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
            [user.workspaceId, current.id, nextVersion, provider, model, promptVersion, inputAssetIds, [outputAssetId], current.parameters, user.id]);
        }

        await client.query('INSERT INTO generation_task_events(task_id,actor_user_id,action,from_status,to_status) VALUES($1,$2,$3,$4,$5)', [current.id, user.id, spec.event, current.status, spec.to]);
        await audit(client, user.workspaceId, user.id, spec.audit, 'generation_task', current.id, request.requestId);
        committedEvent = await insertOutboxEvent(client, {
          workspaceId: user.workspaceId,
          topic: outboxTopics.generationTasks,
          eventType: command === 'start'
            ? outboxEventTypes.generationStarted
            : command === 'complete'
              ? outboxEventTypes.generationSucceeded
              : command === 'fail'
                ? outboxEventTypes.generationFailed
                : command === 'cancel'
                  ? outboxEventTypes.generationCancelled
                  : outboxEventTypes.generationStarted,
          idempotencyKey: outboxIdempotencyKey('generation.task', current.id, spec.to, String(current.status)),
          payload: {
            taskId: current.id,
            taskType: current.type,
            fromStatus: current.status,
            toStatus: spec.to,
            command,
            outputAssetId,
            errorCode,
            errorMessage,
          },
        });
        return updated.rows[0];
      });
      if (committedEvent) await publishOutboxEvent(committedEvent);
      return ok(request, task);
    });
  }
}
