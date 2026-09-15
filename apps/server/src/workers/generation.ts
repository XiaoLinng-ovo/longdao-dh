import type { Job } from 'bullmq';
import { isDatabaseConfigured, query } from '../infrastructure/postgres.js';
import { generationTaskTypes } from '../modules/generation-state.js';
import { getAiProvider } from '../infrastructure/ai-providers/index.js';
import type { AiGenerateResult } from '../infrastructure/ai-providers/types.js';
import { registerMockAiProviders } from '../infrastructure/ai-providers/mock-providers.js';

registerMockAiProviders();

type GenerationJobPayload = {
  taskId?: unknown;
  workspaceId?: unknown;
  jobType?: unknown;
  provider?: unknown;
  model?: unknown;
  promptVersion?: unknown;
};

type GenerationWorkerResult = {
  taskId?: string;
  workspaceId?: string;
  action: 'succeeded' | 'skipped' | 'invalid_payload' | 'failed';
  errorCode?: string;
  reason?: string;
  provider?: string;
  model?: string;
};

type GenerationTaskRow = {
  id: string;
  taskType: string;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  parameters: string | Record<string, unknown> | null;
  inputAssetId: string | null;
  productId: string | null;
  videoId: string | null;
};

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function describeValidationFailure(payload: GenerationJobPayload) {
  const missing = [
    nonEmptyString(payload.taskId) ? null : 'taskId',
    nonEmptyString(payload.workspaceId) ? null : 'workspaceId',
    nonEmptyString(payload.jobType) ? null : 'jobType',
  ].filter((field): field is string => Boolean(field));

  const absent = missing.length > 0 ? `missing ${missing.join(', ')}` : null;
  const invalidType = nonEmptyString(payload.jobType)
    && !generationTaskTypes.includes(payload.jobType as (typeof generationTaskTypes)[number])
    ? `unsupported jobType "${payload.jobType}"`
    : null;

  return [absent, invalidType].filter((reason): reason is string => Boolean(reason)).join(' and ');
}

function defaultProviderContext(jobType: string) {
  return ['frame-analysis', 'storyboard'].includes(jobType)
    ? { provider: 'mock-openai', model: 'gpt-4o-mini-mock' }
    : { provider: 'mock-dify', model: 'workflow-v1-mock' };
}

function normalizeParameters(parameters: GenerationTaskRow['parameters']) : Record<string, unknown> {
  if (parameters && typeof parameters === 'object') return parameters;
  if (typeof parameters === 'string') {
    try {
      const parsed = JSON.parse(parameters);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

function safeJsonStringify(value: unknown) {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ serializationError: 'Unable to serialize provider result' });
  }
}

async function markInvalidIfAddressable(
  payload: GenerationJobPayload,
  reason: string,
) {
  if (!isDatabaseConfigured()) return;

  const taskId = nonEmptyString(payload.taskId) ? payload.taskId : undefined;
  const workspaceId = nonEmptyString(payload.workspaceId) ? payload.workspaceId : undefined;

  if (!taskId || !workspaceId) return;

  await query(
    `UPDATE generation_tasks
       SET status = 'failed',
           progress = 0,
           error_code = 'WORKER_INVALID_PAYLOAD',
           error_message = $3,
           updated_at = now()
     WHERE id::text = $1
       AND workspace_id::text = $2
       AND status = 'queued'`,
    [taskId, workspaceId, reason.slice(0, 500)],
  );
}

async function markProviderFailure(
  taskId: string,
  workspaceId: string,
  provider: string,
  model: string,
  promptVersion: string | null,
  errorCode: string,
  errorMessage: string,
  providerRequestId?: string | null,
) {
  await query(
    `UPDATE generation_tasks
        SET status = 'failed',
            progress = 0,
            provider = $3,
            model = $4,
            prompt_version = $5,
            provider_request_id = $6,
            error_code = $7,
            error_message = $8,
            updated_at = now()
      WHERE id::text = $1
        AND workspace_id::text = $2
        AND status = 'running'`,
    [taskId, workspaceId, provider, model, promptVersion, providerRequestId ?? null, errorCode, errorMessage.slice(0, 500)],
  );
}

export async function processGenerationJob(job: Job): Promise<GenerationWorkerResult> {
  const payload = (job.data ?? {}) as GenerationJobPayload;
  const taskId = nonEmptyString(payload.taskId) ? payload.taskId : undefined;
  const workspaceId = nonEmptyString(payload.workspaceId) ? payload.workspaceId : undefined;
  const jobType = nonEmptyString(payload.jobType) ? payload.jobType : undefined;
  const reason = describeValidationFailure(payload);

  if (!taskId || !workspaceId || !jobType || reason) {
    await markInvalidIfAddressable(payload, reason || 'invalid generation job payload');
    await job.log(`invalid generation payload${reason ? `: ${reason}` : ''}`);
    return {
      taskId,
      workspaceId,
      action: 'invalid_payload',
      errorCode: 'WORKER_INVALID_PAYLOAD',
      reason: reason || 'missing required fields',
    };
  }

  if (!isDatabaseConfigured()) {
    await job.log('generation worker skipped: DATABASE_NOT_CONFIGURED');
    return { taskId, workspaceId, action: 'skipped', reason: 'DATABASE_NOT_CONFIGURED' };
  }

  const started = await query<GenerationTaskRow>(
    `UPDATE generation_tasks
        SET status = 'running',
            progress = 10,
            error_code = NULL,
            error_message = NULL,
            updated_at = now()
      WHERE id::text = $1
        AND workspace_id::text = $2
        AND status = 'queued'
  RETURNING id,
            task_type AS "taskType",
            provider,
            model,
            prompt_version AS "promptVersion",
            parameters,
            input_asset_id AS "inputAssetId",
            product_id AS "productId",
            video_id AS "videoId"`,
    [taskId, workspaceId],
  );

  const task = started?.rows[0];
  if (!task) {
    await job.log(`generation task ${taskId} is not queued; skipping worker update`);
    return { taskId, workspaceId, action: 'skipped' };
  }

  await job.updateProgress(10);

  const fallback = defaultProviderContext(jobType);
  const provider = nonEmptyString(payload.provider)
    ? payload.provider
    : nonEmptyString(task.provider)
      ? task.provider
      : fallback.provider;
  const model = nonEmptyString(payload.model)
    ? payload.model
    : nonEmptyString(task.model)
      ? task.model
      : fallback.model;
  const promptVersion = nonEmptyString(payload.promptVersion)
    ? payload.promptVersion
    : nonEmptyString(task.promptVersion)
      ? task.promptVersion
      : null;

  await query(
    `UPDATE generation_tasks
        SET provider = $3,
            model = $4,
            prompt_version = $5,
            updated_at = now()
      WHERE id::text = $1
        AND workspace_id::text = $2
        AND status = 'running'`,
    [taskId, workspaceId, provider, model, promptVersion],
  );

  const aiProvider = getAiProvider(provider);
  if (!aiProvider) {
    const errorCode = 'AI_PROVIDER_UNAVAILABLE';
    const errorMessage = `AI provider "${provider}" is not registered or unavailable`;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage);
    await job.log(`generation task ${taskId} failed: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

  let result: AiGenerateResult;
  try {
    result = await aiProvider.generate({
      workspaceId,
      taskId,
      taskType: jobType,
      provider,
      model,
      inputReferences: {
        inputAssetId: task.inputAssetId ?? undefined,
        productId: task.productId ?? undefined,
        videoId: task.videoId ?? undefined,
      },
      parameters: normalizeParameters(task.parameters),
      promptVersion: promptVersion ?? undefined,
    });
  } catch (error) {
    const providerError = error as { code?: unknown; message?: unknown };
    const errorCode = nonEmptyString(providerError.code) ? providerError.code : 'AI_PROVIDER_UNAVAILABLE';
    const errorMessage = nonEmptyString(providerError.message)
      ? providerError.message
      : `AI provider "${provider}" failed`;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage);
    await job.log(`generation task ${taskId} provider error: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

  if (result.status !== 'succeeded') {
    const errorCode = nonEmptyString(result.metadata?.errorCode) ? result.metadata.errorCode : 'AI_PROVIDER_FAILED';
    const errorMessage = nonEmptyString(result.metadata?.errorMessage)
      ? result.metadata.errorMessage
      : `AI provider "${provider}" returned a failed result`;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage, result.providerRequestId);
    await job.log(`generation task ${taskId} provider failed result: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

  const providerResult = {
    outputReferences: result.outputReferences ?? null,
    metadata: result.metadata ?? null,
    rawResponse: result.rawResponse ?? null,
  };
  const providerResultJson = safeJsonStringify(providerResult);
  const costAmountNumber = result.costAmountNumber ?? null;
  const costCurrency = result.costCurrency ?? 'CNY';

  const completed = await query(
    `UPDATE generation_tasks
        SET status = 'succeeded',
            progress = 100,
            error_code = NULL,
            error_message = NULL,
            provider = $3,
            model = $4,
            prompt_version = $5,
            provider_request_id = $6,
            provider_result = $7::jsonb,
            cost_amount = $8,
            cost_currency = $9,
            updated_at = now()
      WHERE id::text = $1
        AND workspace_id::text = $2
        AND status = 'running'
  RETURNING id`,
    [taskId, workspaceId, provider, model, promptVersion, result.providerRequestId ?? null, providerResultJson, costAmountNumber, costCurrency],
  );

  if (!completed?.rowCount) {
    await job.log(`generation task ${taskId} left running state before completion; skipping success update`);
    return { taskId, workspaceId, action: 'skipped', provider, model };
  }

  await job.updateProgress(100);
  await job.log(`generation task ${taskId} completed by ${provider}/${model}`);
  return { taskId, workspaceId, action: 'succeeded', provider, model };
}


