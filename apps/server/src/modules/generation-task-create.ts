import { mediaTimingPolicyVersion } from '../infrastructure/original-media-timing-policy.js';
import { qualityRetryPolicy } from '../infrastructure/quality-resilience.js';
import { creationAssetAccess } from './creation-privacy.js';
import { captureGenerationInput } from './generation-input-snapshot.js';
import type { PoolClient } from 'pg';
import type { SessionUser } from '../infrastructure/session.js';
import { HttpError, audit } from '../infrastructure/http.js';
import { normalizeTimeout, normalizeMaxRetries } from './generation-controls.js';
import { getGenerationDefaults } from './settings/service.js';
import { videoSettings } from './fission-original.js';
import { accountForWorkspace, reserveTask, specification, specificationFingerprint } from './billing/service.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxTopics, outboxEventTypes } from '../infrastructure/outbox/events.js';

export const generationTaskFields = `id, workspace_id AS "workspaceId", task_type AS type, status, progress,
  provider_result->'metadata'->'progressInfo' AS "progressInfo",
  provider_result->'metadata'->'videoAttempt' AS "videoAttempt",
  idempotency_key AS "idempotencyKey", product_id AS "productId", video_id AS "videoId",
  input_asset_id AS "inputAssetId", output_asset_id AS "outputAssetId", parameters,
  provider, model, prompt_version AS "promptVersion",
  provider_request_id AS "providerRequestId", provider_result AS "providerResult",
  cost_amount AS "costAmount", cost_currency AS "costCurrency",
  created_by AS "createdBy", retry_count AS "retryCount",
  timeout_seconds AS "timeoutSeconds", max_retries AS "maxRetries",
  error_code AS "errorCode", error_message AS "errorMessage", created_at AS "createdAt", updated_at AS "updatedAt"`;

export type CreateTask = { type: string; quoteId?: string; inputAssetId?: string; productId?: string; videoId?: string; idempotencyKey: string; parameters?: Record<string, unknown>; async?: boolean; provider?: string; model?: string; promptVersion?: string; timeoutSeconds?: number; maxRetries?: number };

export type GenerationUser = SessionUser & { workspaceId: string; role: string };

export async function createGenerationTaskInTransaction(client: PoolClient, user: GenerationUser, body: CreateTask, requestId: string,
  batch?: { batchId: string; itemId: string; stage: string; variant: number; revision: number }, retrySnapshot?: unknown) {
    for (const [key, value] of Object.entries(body.parameters ?? {})) {
      if (!key.endsWith('TaskId') || typeof value !== 'string') continue;
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
        || !(await client.query('SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND created_by=$3',
          [value, user.workspaceId, user.id])).rowCount) throw new HttpError(404, 'TASK_NOT_FOUND');
    }
    if (body.inputAssetId && !(await client.query(
      `SELECT 1 FROM assets a WHERE a.id=$1 AND a.workspace_id=$2 AND ${creationAssetAccess('a', '$3')}`, [body.inputAssetId, user.workspaceId, user.id])).rowCount) throw new HttpError(404, 'ASSET_NOT_FOUND');
    if (!batch && (body.parameters?.workflowVersion === 2 || (body.productId && body.parameters?.renderMode==='ai-original' && ['storyboard','product-video','batch-fission'].includes(body.type)))) {
      throw new HttpError(409, 'BATCH_CONTROL_REQUIRED', '请在裂变批次中提交新版仿写任务');
    }
    if (['product-video','batch-fission'].includes(body.type) && !user.canGenerateVideo) {
      throw new HttpError(403, 'VIDEO_GENERATION_DISABLED', '管理员已关闭当前账号的视频生成权限');
    }
    const requestedCount = body.parameters?.count ?? 1;
    const original = body.parameters?.renderMode === 'ai-original';
    const originalVideoGeneration = original && ['product-video', 'batch-fission'].includes(body.type);
    if (body.type === 'batch-fission' && (typeof requestedCount !== 'number' || !Number.isSafeInteger(requestedCount) || requestedCount < 1 || (!original && requestedCount > 20))) {
      throw new HttpError(400, 'INVALID_VIDEO_COUNT', original ? '视频数量必须是正整数' : '视频数量必须是 1 至 20 的整数');
    }
    // The legacy preset limit applies to remix batches, not individually generated original scripts.
    if (body.type === 'batch-fission' && !original) {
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
    if (original && ['batch-fission', 'storyboard'].includes(body.type)) {
      const count = body.parameters?.count ?? 1;
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) throw new HttpError(400, 'ORIGINAL_COUNT_INVALID', '原创生成数量须为正整数');
    }
    if (body.parameters?.mediaTimingPolicyVersion !== undefined) mediaTimingPolicyVersion(body.parameters.mediaTimingPolicyVersion);
    const taskParameters = { ...body.parameters };
    if (original && ['storyboard', 'product-video', 'batch-fission'].includes(body.type) && !(batch && taskParameters.workflowVersion === 2)) {
      // Snapshot the saved duration so queued tasks and retries survive settings changes.
      const settings = await videoSettings(user.workspaceId);
      taskParameters.durationSeconds = settings.durationSeconds;
      taskParameters.size = settings.size;
      taskParameters.transitionMode = settings.transitionMode ?? 'cut';
    }
    const parameters = JSON.stringify(taskParameters);
    const timeoutSeconds = normalizeTimeout(body.timeoutSeconds ?? (originalVideoGeneration ? 43200 : undefined));
    const maxRetries = normalizeMaxRetries(body.maxRetries ?? (original && ['storyboard', 'product-video', 'batch-fission'].includes(body.type) ? qualityRetryPolicy.maxRetries : undefined));
    const recreationSessionId = typeof body.parameters?.recreationSessionId === 'string' ? body.parameters.recreationSessionId : null;

    let effectiveProductId = body.productId ?? null;
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [user.workspaceId + ':' + body.idempotencyKey]);
      const existing = await client.query(`SELECT ${generationTaskFields}, ((task_type=$3 AND input_asset_id IS NOT DISTINCT FROM $4::uuid
        AND product_id IS NOT DISTINCT FROM $5::uuid AND video_id IS NOT DISTINCT FROM $6::uuid
        AND parameters=$7::jsonb
        AND (provider IS NOT DISTINCT FROM $8::text OR $8::text IS NULL)
        AND (model IS NOT DISTINCT FROM $9::text OR $9::text IS NULL)
        AND (prompt_version IS NOT DISTINCT FROM $10::text OR $10::text IS NULL))
        OR EXISTS (SELECT 1 FROM billing_reservations br JOIN billing_quotes bq ON bq.id=br.quote_id
          WHERE br.task_id=generation_tasks.id AND bq.fingerprint=$11)
        OR EXISTS (SELECT 1 FROM subscription_task_confirmations sc JOIN billing_quotes bq ON bq.id=sc.quote_id
          WHERE sc.task_id=generation_tasks.id AND bq.specification=$12::jsonb)) AS matches
        FROM generation_tasks WHERE workspace_id=$1 AND idempotency_key=$2`,
        [user.workspaceId, body.idempotencyKey, body.type, body.inputAssetId ?? null, body.productId ?? null, body.videoId ?? null, parameters, body.provider ?? null, body.model ?? null, body.promptVersion ?? null, specificationFingerprint({ ...body, parameters: taskParameters }), JSON.stringify(specification({ ...body, parameters: taskParameters }))]);
      if (existing.rows[0]) {
        const { matches, ...task } = existing.rows[0];
        if (!matches || task.createdBy !== user.id) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
        const billed = Boolean((await client.query('SELECT 1 FROM billing_reservations WHERE task_id=$1 UNION ALL SELECT 1 FROM subscription_task_confirmations WHERE task_id=$1', [task.id])).rowCount);
        return { task, created: false, dispatch: body.async === true || billed };
      }
      // Match the settlement order: account first, then the per-user reservation.
      await accountForWorkspace(client, user.workspaceId, true);
      await client.query('INSERT INTO user_access_policies(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [user.id]);
      const quota = await client.query<{ canGenerateVideo: boolean; videoGenerationLimit: number | null; videoGenerationUsed: number }>(
        `SELECT COALESCE(can_generate_video, true) AS "canGenerateVideo",
                video_generation_limit AS "videoGenerationLimit",
                COALESCE(video_generation_used, 0) AS "videoGenerationUsed"
           FROM user_access_policies WHERE user_id=$1 FOR UPDATE`, [user.id]);
      const policy = quota.rows[0];
      if (['product-video','batch-fission'].includes(body.type) && !policy.canGenerateVideo) throw new HttpError(403, 'VIDEO_GENERATION_DISABLED', '管理员已关闭当前账号的视频生成权限');
      if (recreationSessionId && !(await client.query('SELECT 1 FROM recreation_sessions WHERE workspace_id=$1 AND id=$2 AND created_by=$3 FOR SHARE', [user.workspaceId, recreationSessionId, user.id])).rowCount) throw new HttpError(404, 'RECREATION_SESSION_NOT_FOUND');
      if (recreationSessionId && body.productId) throw new HttpError(400, 'RECREATION_PRODUCT_CONFLICT', '复刻任务不能关联商品');
      if (body.productId && !(await client.query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [user.workspaceId, body.productId])).rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      if (body.inputAssetId && !(await client.query("SELECT 1 FROM assets WHERE workspace_id=$1 AND id=$2 AND status='ready' AND deleted_at IS NULL FOR SHARE", [user.workspaceId, body.inputAssetId])).rowCount) throw new HttpError(404, 'ASSET_NOT_FOUND');
      if (body.videoId) {
        const video = await client.query(`SELECT v.product_id FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
          WHERE v.workspace_id=$1 AND v.id=$2 AND v.metadata->>'archivedAt' IS NULL
            AND a.status='ready' AND a.deleted_at IS NULL FOR SHARE OF v,a`, [user.workspaceId, body.videoId]);
        if (!video.rowCount) throw new HttpError(404, 'VIDEO_NOT_AVAILABLE');
        if (!recreationSessionId && body.productId && video.rows[0].product_id !== body.productId) {
          if (body.parameters?.renderMode === 'ai-original') throw new HttpError(400,'REFERENCE_PRODUCT_MISMATCH','参考视频必须关联当前商品，请重新选择对应素材');
          // Recommended fallback materials may come from another catalog item.
          // Resolve to the source material's product so the generation chain stays consistent.
          effectiveProductId = video.rows[0].product_id ?? null;
        }
      }
      const inputSnapshot = retrySnapshot ?? (originalVideoGeneration && taskParameters.workflowVersion === 2
        ? await captureGenerationInput(client, user.workspaceId, { ...body, parameters: taskParameters }, batch) : null);
      const result = await client.query(`INSERT INTO generation_tasks(workspace_id,input_asset_id,task_type,product_id,video_id,idempotency_key,parameters,provider,model,prompt_version,timeout_seconds,max_retries,created_by,input_snapshot)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14::jsonb) RETURNING ${generationTaskFields}`,
        [user.workspaceId, body.inputAssetId ?? null, body.type, effectiveProductId, body.videoId ?? null, body.idempotencyKey, parameters, body.provider ?? null, body.model ?? null, body.promptVersion ?? null, timeoutSeconds, maxRetries, user.id, inputSnapshot ? JSON.stringify(inputSnapshot) : null]);
      const task = result.rows[0];
      if (batch) await client.query(
        'INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [task.id,batch.batchId,batch.itemId,user.workspaceId,batch.stage,batch.variant,batch.revision]);
      const billed = await reserveTask(client, user, task.id, { ...body, parameters: taskParameters }, body.quoteId);
      const dispatch = body.async === true || billed;
      if (dispatch && !batch) {
        await insertOutboxEvent(client, {
          workspaceId: user.workspaceId, topic: outboxTopics.generationTasks,
          eventType: outboxEventTypes.generationRequested,
          idempotencyKey: `generation.requested:${task.id}`,
          payload: { taskId: task.id },
        });
      }
      await client.query("INSERT INTO generation_task_events(task_id,actor_user_id,action,to_status) VALUES($1,$2,'created','queued')", [task.id, user.id]);
      await audit(client, user.workspaceId, user.id, 'task.create', 'generation_task', task.id, requestId);
      return { task, created: true, dispatch };

}

