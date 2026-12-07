import type { FastifyInstance } from 'fastify';
import { isDeepStrictEqual } from 'node:util';
import { creationAssetAccess } from './creation-privacy.js';
import {registerNativeSpeechReviewRoutes} from './native-speech-review.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { createGenerationTaskInTransaction, generationTaskFields as fields, type CreateTask } from './generation-task-create.js';
import { HttpError, workspaceUser, writerRoles, workerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { isRedisConfigured } from '../infrastructure/redis.js';
import { enqueueGenerationTask, recordGenerationEnqueueFailure } from '../infrastructure/jobs/generation.js';
import { analysisFramePreviews } from './video-frame-analysis.js';
import { processGenerationJob } from '../workers/generation.js';
import { ok } from '../types.js';
import { generationTaskTypes, taskStatuses, taskTransition, type TaskStatus, type TaskCommand } from './generation-state.js';
import { clampProgress } from './generation-controls.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';
import { publishOutboxEvent } from '../infrastructure/jobs/outbox.js';
import { accountForWorkspace, freeGenerationAccess, requireActive } from './billing/service.js';
import { presentGeneration } from './fission-presentation.js';
import { assertOriginalVideoResume } from './original-shot-service.js';
import { videoConfig } from './fission-original.js';
import { isLegacyRejectedVideoSubmission } from '../infrastructure/ai-providers/video-submission.js';
import { planOriginalShotRetry, applyOriginalShotRetry } from './original-shot-retry.js';
import { assertCreativeRetryAllowed, registerCreativeRecoveryRoutes } from './creative-request-recovery.js';

type ListQuery = { page: number; pageSize: number; status?: string; statuses?: string; type?: string };
const taskNames = `(SELECT p.title FROM products p WHERE p.id=generation_tasks.product_id AND p.workspace_id=generation_tasks.workspace_id) AS "productName",
  (SELECT v.title FROM video_materials v WHERE v.id=generation_tasks.video_id AND v.workspace_id=generation_tasks.workspace_id) AS "videoTitle"`;
const videoConfigurationUpdated = `(parameters->>'audioMode'='model-native' AND EXISTS(SELECT 1 FROM fission_original_shots s JOIN assets a ON a.id=s.asset_id AND a.workspace_id=s.workspace_id WHERE s.task_id=generation_tasks.id AND s.workspace_id=generation_tasks.workspace_id AND a.status='ready' AND a.deleted_at IS NULL)) AS "nativeShotsAvailable", CASE WHEN status='failed' AND (provider_result->'metadata'->'videoAttempt' IS NOT NULL
  OR error_code IN ('VIDEO_PROVIDER_HTTP_ERROR','VIDEO_SUBMISSION_UNCERTAIN')) THEN EXISTS (
  SELECT 1 FROM workspaces w
  LEFT JOIN enterprise_ai_settings s ON s.organization_id=w.organization_id
  LEFT JOIN enterprise_ai_bindings b ON b.organization_id=w.organization_id AND b.capability='video_generation'
  LEFT JOIN enterprise_ai_configs c ON c.id=b.config_id AND c.organization_id=w.organization_id
  LEFT JOIN enterprise_ai_config_versions v ON v.config_id=c.id AND v.revision=c.runtime_revision
  WHERE w.id=generation_tasks.workspace_id AND (s.updated_at>generation_tasks.updated_at
    OR b.updated_at>generation_tasks.updated_at OR v.created_at>generation_tasks.updated_at)
  ) ELSE false END AS "videoConfigurationUpdated"`;

const bodySchema = {
  type: 'object', additionalProperties: false,
  properties: {
    retryOperationId: uuidSchema,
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
  await registerCreativeRecoveryRoutes(app);
  await registerNativeSpeechReviewRoutes(app);
  app.post<{Params:{id:string}}>('/api/v1/generation-tasks/:id/retry-plan', {schema:{params:idParams}}, async request=>{
    const user=await workspaceUser(request,writerRoles);
    if(!user.canGenerateVideo)throw new HttpError(403,'VIDEO_GENERATION_DISABLED');
    return ok(request,await withTransaction(async c=>{
      const task=(await c.query("SELECT parameters,retry_count FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND created_by=$3 AND status='failed' FOR UPDATE",[request.params.id,user.workspaceId,user.id])).rows[0];
      if(!task)throw new HttpError(409,'VIDEO_RETRY_NOT_FAILED','任务已不处于失败状态，请刷新');
      if(task.parameters.renderMode!=='ai-original')throw new HttpError(409,'VIDEO_RETRY_NOT_ORIGINAL');
      if((await c.query('SELECT 1 FROM fission_batch_tasks WHERE task_id=$1',[request.params.id])).rowCount)throw new HttpError(409,'BATCH_CONTROL_REQUIRED','请通过裂变批次确认重试计划');
      const plan=await planOriginalShotRetry(c,user.workspaceId,request.params.id);
      const row=(await c.query('INSERT INTO original_shot_retry_plans(workspace_id,task_id,created_by,retry_count,plan) VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id',[user.workspaceId,request.params.id,user.id,task.retry_count,JSON.stringify(plan)])).rows[0];
      return {operationId:row.id,...plan};
    }));
  });
  app.get<{Params:{id:string}}>('/api/v1/generation-tasks/:id/shot-attempts',{schema:{params:idParams}},async request=>{
    const user=await workspaceUser(request);
    const rows=await query('SELECT s.variant_index AS "variantIndex",s.shot_index AS "shotIndex",a.attempt_number AS "attemptNumber",a.status,a.provider_job_id AS "providerJobId",a.asset_id AS "assetId",a.error_code AS "errorCode",a.error_message AS "errorMessage",a.upstream_request_id AS "upstreamRequestId",a.created_at AS "createdAt",a.updated_at AS "updatedAt" FROM fission_original_shots s JOIN original_shot_attempts a ON a.shot_id=s.id JOIN generation_tasks t ON t.id=s.task_id WHERE s.task_id=$1 AND s.workspace_id=$2 AND t.created_by=$3 ORDER BY s.variant_index,s.shot_index,a.attempt_number',[request.params.id,user.workspaceId,user.id]);
    return ok(request,rows?.rows??[]);
  });
  app.post<{ Body: CreateTask }>('/api/v1/generation-tasks', { schema: { body: {
    type: 'object', additionalProperties: false, required: ['type', 'idempotencyKey'], properties: {
      type: { type: 'string', enum: [...generationTaskTypes] }, idempotencyKey: { type: 'string', minLength: 1, maxLength: 128, pattern: '.*\\S.*' },
      quoteId: uuidSchema, inputAssetId: uuidSchema, productId: uuidSchema, videoId: uuidSchema, parameters: { type: 'object' }, async: { type: 'boolean', default: false }, provider: { type: 'string', maxLength: 120 }, model: { type: 'string', maxLength: 120 }, promptVersion: { type: 'string', maxLength: 120 }, timeoutSeconds: { type: 'integer', minimum: 1, maximum: 86400 }, maxRetries: { type: 'integer', minimum: 0, maximum: 20 },
    },
  } } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    let outcome = await withTransaction(client => createGenerationTaskInTransaction(client, user, body, request.requestId));
    if (outcome.dispatch && outcome.task.status === 'queued') {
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
        outcome = { ...outcome, task: refreshed?.rows[0] ?? outcome.task };
      } else {
        try {
          await enqueueGenerationTask(outcome.task);
        } catch (error) {
          request.log.error({ err: error, taskId: outcome.task.id }, 'Generation queue submission failed');
          await recordGenerationEnqueueFailure(outcome.task.id, user.workspaceId);
          throw new HttpError(503, 'ASYNC_UNAVAILABLE', '任务提交失败，后台队列暂时不可用，请稍后重试');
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
      const typeFilter = 'AND ($4::text IS NULL OR task_type=$4)';
      const values = [user.workspaceId, normalizedStatuses ?? status ?? null, user.id, type ?? null];
      const count = await client.query(`SELECT count(*) FROM generation_tasks WHERE workspace_id=$1 AND created_by=$3 ${statusFilter} ${typeFilter}`, values);
      const rows = await client.query(`SELECT ${fields}, ${videoConfigurationUpdated}, ${taskNames},
        (SELECT batch_id FROM fission_batch_tasks WHERE task_id=generation_tasks.id) AS "batchId",
        (SELECT item_id FROM fission_batch_tasks WHERE task_id=generation_tasks.id) AS "batchItemId",
        EXISTS(SELECT 1 FROM fission_batch_tasks bt JOIN fission_batches b ON b.id=bt.batch_id
          WHERE bt.task_id=generation_tasks.id AND b.deleted_at IS NOT NULL) AS "batchDeleted"
        FROM generation_tasks WHERE workspace_id=$1 AND created_by=$3 ${statusFilter} ${typeFilter} ORDER BY created_at DESC,id DESC LIMIT $5 OFFSET $6`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows.map(row => presentGeneration(row, user.role)), Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/generation-tasks/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${fields}, ${videoConfigurationUpdated}, ${taskNames} FROM generation_tasks WHERE id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'TASK_NOT_FOUND');
    return ok(request, presentGeneration(result.rows[0], user.role));
  });

  app.get<{ Params: { id: string } }>('/api/v1/generation-tasks/:id/versions', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const task = await query('SELECT parameters FROM generation_tasks WHERE id=$1 AND workspace_id=$2', [request.params.id, user.workspaceId]);
    if (!task?.rows[0]) throw new HttpError(404, 'TASK_NOT_FOUND');
    const result = await query(`SELECT id, task_id AS "taskId", version, origin, provider, model,
      prompt_version AS "promptVersion", input_asset_ids AS "inputAssetIds", output_asset_ids AS "outputAssetIds",
      parameters, cost, created_by AS "createdBy", created_at AS "createdAt"
      FROM generation_versions
      WHERE task_id=$1 AND workspace_id=$2
      ORDER BY version DESC`, [request.params.id, user.workspaceId]);
    const rows = (result?.rows ?? []).map(row => presentGeneration(row, user.role, task.rows[0].parameters));
    const visual = rows.filter(row => row.origin !== 'manual-edit' && row.parameters?.analysisEvidence?.analysisBasis === 'video-frames');
    if (visual.length) {
      const frames = await analysisFramePreviews(user.workspaceId, request.params.id).catch(error => {
        request.log.warn({ err: error }, 'Analysis frame previews unavailable');
        return [];
      });
      for (const row of visual) row.parameters = { ...row.parameters,
        analysisEvidence: { ...row.parameters.analysisEvidence, frames: row.parameters.analysisEvidence.frames.map((frame: { assetId: string }) => ({ ...frame, url: frames.find(item => item.assetId === frame.assetId)?.url })) } };
    }
    return ok(request, rows);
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
      for (const [references, allowShared] of [[inputAssetIds, true], [outputAssetIds, false]] as const) {
        const assetIds = [...new Set(references)];
        if (!assetIds.length) continue;
        const allowed = await client.query(`SELECT a.id FROM assets a WHERE a.workspace_id=$1
          AND a.id=ANY($2::uuid[]) AND a.deleted_at IS NULL AND ${creationAssetAccess('a', '$3', allowShared)}`,
          [user.workspaceId, assetIds, user.id]);
        if (allowed.rowCount !== assetIds.length) throw new HttpError(404, 'ASSET_NOT_FOUND');
      }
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
      const info = { kind: 'units', stage: '任务执行进度', completed: progress, total: 100, unit: '' };
      const updated = await client.query(`UPDATE generation_tasks SET progress=$3,
        provider_result=jsonb_set(COALESCE(provider_result,'{}'::jsonb),'{metadata}',COALESCE(provider_result->'metadata','{}'::jsonb) || $4::jsonb),
        updated_at=now() WHERE id=$1 AND workspace_id=$2 RETURNING ${fields}`, [current.id, user.workspaceId, progress, JSON.stringify({progressInfo: info})]);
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
        if(command==='retry')await assertCreativeRetryAllowed(client,user.workspaceId,current.id);
        const retryOperation=command==='retry'&&typeof body.retryOperationId==='string'?(await client.query('SELECT * FROM original_shot_retry_plans WHERE id=$1 AND task_id=$2 AND workspace_id=$3 AND created_by=$4 FOR UPDATE',[body.retryOperationId,current.id,user.workspaceId,user.id])).rows[0]:null;
        if(retryOperation?.committed)return current;
        if (['start','retry','cancel'].includes(command) && (await client.query('SELECT 1 FROM fission_batch_tasks WHERE task_id=$1',[current.id])).rowCount) {
          throw new HttpError(409,'BATCH_CONTROL_REQUIRED','请在裂变批次中暂停后续任务或重试失败项');
        }
        if ((command === 'retry' || command === 'start') && current.type !== 'frame-analysis' && !user.canGenerateVideo) {
          throw new HttpError(403, 'VIDEO_GENERATION_DISABLED', '管理员已关闭当前账号的视频生成权限');
        }
        const billed = Boolean((await client.query('SELECT 1 FROM billing_reservations WHERE task_id=$1 UNION ALL SELECT 1 FROM subscription_task_confirmations WHERE task_id=$1', [current.id])).rowCount);
        if (billed && command !== 'cancel') {
          throw new HttpError(409, 'BILLING_WORKER_CONTROLLED', '已确认任务由后台执行；请重新确认后创建任务，裂变任务可在批次中恢复');
        }
        if (command === 'retry' || command === 'start') {
          const account = await accountForWorkspace(client, user.workspaceId, true);
          if (!await freeGenerationAccess(client, user, account)) {
            if (account) requireActive(account);
            throw new HttpError(402, 'BILLING_QUOTE_REQUIRED', '请重新确认后创建任务，历史任务不能直接启动或重试');
          }
        }
        const spec = taskTransition(current.status as TaskStatus, command as TaskCommand);
        if (!spec) throw new HttpError(409, 'INVALID_TRANSITION', `Task cannot move from ${current.status} for ${command}`);
        if (current.status === spec.to) return current;
        if (command === 'retry' && current.parameters?.renderMode === 'ai-original' && current.type !== 'storyboard') {
          if(!retryOperation)throw new HttpError(409,'VIDEO_RETRY_PLAN_REQUIRED','请先确认失败片段和新增生成费用');
          if(retryOperation.retry_count!==current.retryCount||Date.now()-new Date(retryOperation.created_at).getTime()>300000)throw new HttpError(409,'VIDEO_RETRY_PLAN_EXPIRED','重试计划已过期或任务已变化，请重新确认');
          const fresh=await planOriginalShotRetry(client,user.workspaceId,current.id);
          if(!isDeepStrictEqual(fresh,retryOperation.plan))throw new HttpError(409,'VIDEO_RETRY_PLAN_CHANGED','片段状态已变化，请重新确认');
          await applyOriginalShotRetry(client,user.workspaceId,current.id,fresh);
          await client.query('UPDATE original_shot_retry_plans SET committed=true WHERE id=$1',[retryOperation.id]);
          const legacyRejection = isLegacyRejectedVideoSubmission(current.errorCode, current.errorMessage);
          if (await assertOriginalVideoResume(user.workspaceId, current.id, undefined, client, legacyRejection)) {
            await assertOriginalVideoResume(user.workspaceId, current.id, await videoConfig(user.workspaceId, current.parameters,current.id), client, legacyRejection);
          }
          if (legacyRejection) await client.query(`DELETE FROM fission_original_shots WHERE workspace_id=$1 AND task_id=$2
            AND provider_job_id IS NULL AND asset_id IS NULL AND provider_config_fingerprint IS NULL`, [user.workspaceId, current.id]);
        }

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
          progress=CASE WHEN $3='succeeded' THEN 100 WHEN $3='queued' THEN 0 ELSE progress END,
          started_at=CASE WHEN $3='queued' THEN NULL ELSE started_at END,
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
          idempotencyKey: outboxIdempotencyKey('generation.task', current.id, spec.to, String(current.status), String(updated.rows[0].retryCount)),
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
      if (command === 'retry' && committedEvent) {
        const refreshed = await query(`SELECT ${fields} FROM generation_tasks WHERE id=$1 AND workspace_id=$2`, [task.id, user.workspaceId]);
        const latestTask = refreshed?.rows[0] ?? task;
        if (isRedisConfigured()) {
          try {
            await enqueueGenerationTask(latestTask);
          } catch (error) {
            request.log.error({ err: error, taskId: latestTask.id }, 'Generation retry submission failed');
            await recordGenerationEnqueueFailure(latestTask.id, user.workspaceId);
            throw new HttpError(503, 'ASYNC_UNAVAILABLE', '重试任务未能提交，请稍后重试');
          }
        } else {
          await processGenerationJob({
            data: {
              taskId: latestTask.id,
              workspaceId: latestTask.workspaceId,
              jobType: latestTask.type,
              provider: latestTask.provider ?? null,
              model: latestTask.model ?? null,
              promptVersion: latestTask.promptVersion ?? null,
            },
            log: async () => undefined,
            updateProgress: async () => undefined,
          } as never);
        }
        const finalTask = await query(`SELECT ${fields} FROM generation_tasks WHERE id=$1 AND workspace_id=$2`, [latestTask.id, user.workspaceId]);
        return ok(request, finalTask?.rows[0] ?? latestTask);
      }
      return ok(request, task);
    });
  }
}
