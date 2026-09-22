import type { Job } from 'bullmq';
import type { PoolClient } from 'pg';
import { isDatabaseConfigured, query, withTransaction } from '../infrastructure/postgres.js';
import { generationTaskTypes, type GenerationTaskType } from '../modules/generation-state.js';
import { getAiProvider } from '../infrastructure/ai-providers/index.js';
import { getConfiguredAiProvider } from '../infrastructure/ai-providers/configured-provider.js';
import { registerMockAiProviders } from '../infrastructure/ai-providers/mock-providers.js';
import { buildPromptParameters } from '../infrastructure/ai-providers/prompt-builder.js';
import type { AiProvider } from '../infrastructure/ai-providers/types.js';
import { completeWorkflowStepForRef } from '../modules/workflows.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { renderProductVideo, renderSceneImage } from '../infrastructure/media-renderer.js';
import { buildMediaMetadata, buildObjectKey, fissionVariantToScene, productVideoToScenes } from './media-plan.js';
import {
  extractAiText,
  extractStructuredOutput,
  fissionVariantsFromOutput,
  isRecordLike,
  normalizeParameters,
  normalizeStringArray,
  nonEmptyString,
  optionalString,
  productVideoContentFromOutput,
  type FissionVariant,
  type ProductVideoContent,
  type ProviderResultShape,
} from './generation-output.js';
export { extractStructuredOutput, fissionVariantsFromOutput, productVideoContentFromOutput } from './generation-output.js';

import { selectGenerationProvider } from './provider-selection.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxEventTypes, outboxIdempotencyKey, outboxTopics } from '../infrastructure/outbox/events.js';


if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_MOCK_AI_PROVIDERS === 'true') {
  registerMockAiProviders();
}

type GenerationJobPayload = Record<string, unknown>;

type GenerationTaskRow = {
  id: string;
  workspaceId: string;
  taskType: string;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  parameters: unknown;
  inputAssetId: string | null;
  productId: string | null;
  videoId: string | null;
  outputAssetId: string | null;
  timeoutSeconds: number;
};

type ProductContext = {
  id: string;
  title: string;
  categoryPath: string[];
  tags: string[];
  metrics: Record<string, unknown>;
};

type VideoContext = {
  id: string;
  title: string;
  creatorName: string | null;
  platform: string | null;
  views: number;
  conversionRate: number;
  durationSeconds: number;
  reviewStatus: string | null;
  tags: string[];
};

type PersistContext = {
  taskId: string;
  workspaceId: string;
  provider: string;
  model: string;
  promptVersion: string | null;
  providerResult: ProviderResultShape;
  costAmountNumber: number | null;
  costCurrency: string;
  upstreamAnalysis?: Record<string, unknown> | null;
};

function describeValidationFailure(payload: GenerationJobPayload): string {
  const missing = [
    optionalString(payload.taskId) ? null : 'taskId',
    optionalString(payload.workspaceId) ? null : 'workspaceId',
    optionalString(payload.jobType) ? null : 'jobType',
  ].filter((field): field is string => Boolean(field));
  const absent = missing.length > 0 ? `missing ${missing.join(', ')}` : null;
  const jobType = optionalString(payload.jobType);
  const invalidType = jobType && !(generationTaskTypes as readonly string[]).includes(jobType)
    ? `unsupported jobType "${jobType}"`
    : null;
  return [absent, invalidType].filter((reason): reason is string => Boolean(reason)).join(' and ');
}

function defaultProviderContext(jobType: GenerationTaskType): { provider: string; model: string } {
  return ['frame-analysis', 'storyboard'].includes(jobType)
    ? { provider: 'mock-openai', model: 'gpt-4o-mini-mock' }
    : { provider: 'mock-dify', model: 'workflow-v1-mock' };
}

/**
 * 读取上游生成任务最新版本的 aiStructuredOutput。
 * 只接受当前 workspace 内、已成功任务的版本，避免跨租户读取。
 */
async function loadUpstreamAnalysis(workspaceId: string, value: unknown): Promise<Record<string, unknown> | null> {
  const taskId = optionalString(value);
  if (!taskId || !isDatabaseConfigured()) return null;
  const result = await query<{ parameters: unknown }>(
    `SELECT gv.parameters
       FROM generation_versions gv
       JOIN generation_tasks gt ON gt.id = gv.task_id AND gt.workspace_id = gv.workspace_id
      WHERE gv.workspace_id = $1
        AND gv.task_id = $2
        AND gt.status = 'succeeded'
      ORDER BY gv.version DESC
      LIMIT 1`,
    [workspaceId, taskId],
  );
  const row = result?.rows[0];
  if (!row) return null;
  const parameters = normalizeParameters(row.parameters);
  // 兼容两类版本：模型生成的 aiStructuredOutput，以及人工微调版本写入的 analysis。
  // 人工微调是 storyboard 的显式上游，优先级低于显式 aiStructuredOutput。
  const structured = isRecordLike(parameters.aiStructuredOutput)
    ? parameters.aiStructuredOutput
    : isRecordLike(parameters.analysis)
      ? parameters.analysis
      : null;
  return structured;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ serializationError: 'Unable to serialize provider result' });
  }
}

/**
 * 生成任务心跳：长耗时模型调用期间周期性刷新 updated_at，
 * 避免超时扫描器把仍在正常运行的任务误判为超时。
 * Worker 进程崩溃后心跳停止，updated_at 不再更新，超时扫描即可接管。
 */
function startGenerationHeartbeat(taskId: string, workspaceId: string, timeoutSeconds: number): () => void {
  const periodMs = Math.min(30_000, Math.max(5_000, Math.floor((timeoutSeconds * 1000) / 3)));
  const timer = setInterval(() => {
    void query(
      `UPDATE generation_tasks
          SET updated_at = now()
        WHERE id::text = $1
          AND workspace_id::text = $2
          AND status = 'running'`,
      [taskId, workspaceId],
    ).catch(() => undefined);
  }, periodMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function markInvalidIfAddressable(payload: GenerationJobPayload, reason: string): Promise<void> {
  if (!isDatabaseConfigured()) return;
  const taskId = optionalString(payload.taskId);
  const workspaceId = optionalString(payload.workspaceId);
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
  providerRequestId?: string,
): Promise<void> {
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

/**
 * 读取生成所需的真实业务上下文：商品基础信息 + 最近一期经营指标 + 源视频信息。
 * 这些字段会通过 buildPromptParameters 注入提示词，避免模型凭空编造商品事实。
 */
export async function loadGenerationContext(input: {
  workspaceId: string;
  productId?: string | null;
  videoId?: string | null;
}): Promise<{ product: ProductContext | null; video: VideoContext | null }> {
  let product: ProductContext | null = null;
  if (input.productId && isDatabaseConfigured()) {
    const result = await query<{
      id: string;
      title: string;
      categoryPath: string[] | null;
      metadata: unknown;
      metrics: unknown;
    }>(
      `SELECT p.id,
              p.title,
              p.category_path AS "categoryPath",
              p.metadata,
              COALESCE(m.metrics, '{}'::jsonb) AS metrics
         FROM products p
         LEFT JOIN LATERAL (
              SELECT pm.metrics
                FROM product_metrics pm
               WHERE pm.product_id = p.id
                 AND pm.workspace_id = p.workspace_id
               ORDER BY pm.period_end DESC
               LIMIT 1
         ) m ON true
        WHERE p.id::text = $1
          AND p.workspace_id::text = $2`,
      [input.productId, input.workspaceId],
    );
    const row = result?.rows[0];
    if (row) {
      const metadata = isRecordLike(row.metadata) ? row.metadata : {};
      const metrics = isRecordLike(row.metrics) ? row.metrics : {};
      product = {
        id: row.id,
        title: row.title,
        categoryPath: Array.isArray(row.categoryPath) ? row.categoryPath : [],
        tags: normalizeStringArray(metadata.tags),
        metrics: { ...metadata, ...metrics },
      };
    }
  }

  let video: VideoContext | null = null;
  if (input.videoId && isDatabaseConfigured()) {
    const result = await query<{
      id: string;
      title: string;
      creatorName: string | null;
      platform: string | null;
      views: number | string | null;
      conversionRate: number | string | null;
      durationSeconds: number | string | null;
      reviewStatus: string | null;
      metadata: unknown;
    }>(
      `SELECT v.id,
              v.title,
              v.creator_name AS "creatorName",
              v.source_platform AS platform,
              v.views,
              v.conversion_rate AS "conversionRate",
              v.duration_seconds AS "durationSeconds",
              v.review_status AS "reviewStatus",
              v.metadata
         FROM video_materials v
        WHERE v.id::text = $1
          AND v.workspace_id::text = $2`,
      [input.videoId, input.workspaceId],
    );
    const row = result?.rows[0];
    if (row) {
      const metadata = isRecordLike(row.metadata) ? row.metadata : {};
      video = {
        id: row.id,
        title: row.title,
        creatorName: row.creatorName,
        platform: row.platform,
        views: Number(row.views ?? 0),
        conversionRate: Number(row.conversionRate ?? 0),
        durationSeconds: Number(row.durationSeconds ?? 0),
        reviewStatus: row.reviewStatus,
        tags: normalizeStringArray(metadata.tags),
      };
    }
  }

  return { product, video };
}

export async function processGenerationJob(job: Job<GenerationJobPayload>) {
  const payload: GenerationJobPayload = (job.data ?? {}) as GenerationJobPayload;
  const taskId = optionalString(payload.taskId);
  const workspaceId = optionalString(payload.workspaceId);
  const jobType = optionalString(payload.jobType);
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
            started_at = now(),
            progress = 10,
            error_code = NULL,
            error_message = NULL,
            updated_at = now()
      WHERE id::text = $1
        AND workspace_id::text = $2
        AND status = 'queued'
  RETURNING id,
            workspace_id AS "workspaceId",
            task_type AS "taskType",
            provider,
            model,
            prompt_version AS "promptVersion",
            parameters,
            input_asset_id AS "inputAssetId",
            product_id AS "productId",
            video_id AS "videoId",
            output_asset_id AS "outputAssetId",
            timeout_seconds AS "timeoutSeconds"`,
    [taskId, workspaceId],
  );
  const task = started?.rows[0];
  if (!task) {
    await job.log(`generation task ${taskId} is not queued; skipping worker update`);
    return { taskId, workspaceId, action: 'skipped' };
  }

  await job.updateProgress(10);

  const promptVersion = optionalString(payload.promptVersion)
    ?? optionalString(task.promptVersion)
    ?? null;
  const explicitProvider = optionalString(payload.provider) ?? optionalString(task.provider) ?? null;
  const explicitModel = optionalString(payload.model) ?? optionalString(task.model) ?? null;

  // 真实大模型配置优先：已配置工作区模型时，任务上的历史 provider/model 不应覆盖它。
  const configured = await getConfiguredAiProvider(workspaceId);
  const selection = selectGenerationProvider({
    configured: configured ? { name: configured.provider.name, model: configured.model } : null,
    explicitProvider,
    explicitModel,
  });
  let provider = selection.provider;
  let model = selection.model;
  let aiProvider: AiProvider | undefined = configured?.provider;
  if (!aiProvider && selection.configured && explicitProvider) {
    aiProvider = getAiProvider(explicitProvider);
  }
  if (!aiProvider && process.env.NODE_ENV !== 'production') {
    const fallbackName = ['frame-analysis', 'storyboard'].includes(jobType) ? 'mock-openai' : 'mock-dify';
    const fallback = getAiProvider(fallbackName);
    if (fallback) {
      aiProvider = fallback;
      provider = fallback.name;
      model = fallbackName === 'mock-openai' ? 'gpt-4o-mini-mock' : 'workflow-v1-mock';
      await job.log(`generation task ${taskId} using local fallback provider ${provider}/${model}`);
    }
  }

  // Production still fails closed; development may use the logged fallback above.
  if (!aiProvider) {
    const errorCode = 'AI_PROVIDER_NOT_CONFIGURED';
    const errorMessage = '当前工作区尚未配置可用的大模型（需配置 Base URL、API Key 并选择模型）';
    await markProviderFailure(
      taskId,
      workspaceId,
      provider || 'openai-compatible',
      model || 'unconfigured',
      promptVersion,
      errorCode,
      errorMessage,
    );
    await job.log(`generation task ${taskId} failed: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider: provider || 'openai-compatible', model: model || 'unconfigured' };
  }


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

  if (!aiProvider) {
    const errorCode = 'AI_PROVIDER_UNAVAILABLE';
    const errorMessage = `AI provider "${provider}" is not registered or unavailable`;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage);
    await job.log(`generation task ${taskId} failed: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

  const parameters = normalizeParameters(task.parameters);
  const context = await loadGenerationContext({
    workspaceId,
    productId: task.productId,
    videoId: task.videoId,
  });
  // frame-analysis -> manual-edit -> storyboard：把上游结构化分析显式注入提示词，
  // 保证分镜基于已确认的人工微调结果，而不是重新猜测。
  const upstreamAnalysis = await loadUpstreamAnalysis(workspaceId, parameters.analysisTaskId);
  const generationParameters = upstreamAnalysis ? { ...parameters, upstreamAnalysis } : parameters;
  const promptParameters = buildPromptParameters(
    {
      taskType: jobType,
      product: context.product,
      video: context.video,
      parameters: generationParameters,
      promptVersion,
    },
    generationParameters,
  );

  let result;
  const stopHeartbeat = startGenerationHeartbeat(taskId, workspaceId, task.timeoutSeconds ?? 1800);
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
      parameters: promptParameters,
      promptVersion: promptVersion ?? undefined,
    });
  } catch (error) {
    const providerError = isRecordLike(error) ? error : {};
    const errorCode = optionalString(providerError.code) ?? 'AI_PROVIDER_UNAVAILABLE';
    const errorMessage = optionalString(providerError.message) ?? `AI provider "${provider}" failed`;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage);
    await job.log(`generation task ${taskId} provider error: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  } finally {
    stopHeartbeat();
  }

  if (result.status !== 'succeeded') {
    const metadata = result.metadata ?? {};
    const errorCode = optionalString(metadata.errorCode) ?? 'AI_PROVIDER_FAILED';
    const errorMessage = optionalString(metadata.errorMessage) ?? `AI provider "${provider}" returned a failed result`;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage, result.providerRequestId);
    await job.log(`generation task ${taskId} provider failed result: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

  const providerResult: ProviderResultShape = {
    outputReferences: result.outputReferences ?? null,
    metadata: result.metadata ?? null,
    rawResponse: result.rawResponse ?? null,
  };
  const providerResultJson = safeJsonStringify(providerResult);
  const costAmountNumber = result.costAmountNumber ?? null;
  const costCurrency = result.costCurrency ?? 'CNY';

  // 先持久化产物，再标记任务成功；避免媒体渲染或落库失败时仍显示 succeeded。
  try {
    await persistGenerationOutputs({
      taskId,
      workspaceId,
      provider,
      model,
      promptVersion,
      providerResult,
      costAmountNumber,
      costCurrency,
      upstreamAnalysis,
    });
  } catch (error) {
    const errorCode = 'GENERATION_OUTPUT_PERSIST_FAILED';
    const errorMessage = error instanceof Error ? error.message : String(error);
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage, result.providerRequestId);
    await job.log(`generation task ${taskId} failed: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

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

export async function persistGenerationOutputs(context: PersistContext): Promise<void> {
  const { taskId, workspaceId } = context;
  try {
    await withTransaction(async (client: PoolClient) => {
      const found = await client.query<GenerationTaskRow>(
        `SELECT id,
                workspace_id AS "workspaceId",
                task_type AS "taskType",
                provider,
                model,
                prompt_version AS "promptVersion",
                parameters,
                input_asset_id AS "inputAssetId",
                product_id AS "productId",
                video_id AS "videoId",
                output_asset_id AS "outputAssetId"
           FROM generation_tasks
          WHERE id::text = $1
            AND workspace_id::text = $2
            AND status IN ('running','succeeded')
          FOR UPDATE`,
        [taskId, workspaceId],
      );
      const task = found.rows[0];
      if (!task) {
        throw new Error(
          'generation task ' + taskId + ' is not in running/succeeded state; refusing to persist outputs',
        );
      }

      const kind = task.taskType;
      const parameters = normalizeParameters(task.parameters);
      const structured = extractStructuredOutput(context.providerResult);
      let productId = task.productId;
      if (!productId && task.videoId) {
        const videoRow = await client.query<{ productId: string | null }>(
          `SELECT product_id AS "productId"
             FROM video_materials
            WHERE id::text = $1
              AND workspace_id::text = $2`,
          [task.videoId, workspaceId],
        );
        productId = videoRow.rows[0]?.productId ?? null;
      }

      let productTitle: string | undefined;
      if (productId) {
        const productRow = await client.query<{ title: string | null }>(
          `SELECT title FROM products WHERE id::text = $1 AND workspace_id::text = $2`,
          [productId, workspaceId],
        );
        productTitle = productRow.rows[0]?.title ?? undefined;
      }

      const inputAssetIds = task.inputAssetId ? [task.inputAssetId] : [];
      const outputAssetIds: string[] = [];

      const storage = getObjectStorage();
      const storageReady = storage.isConfigured();
      const storageBucket = storageReady ? await storage.ensureBucket().catch(() => storage.defaultBucket) : storage.defaultBucket;

      const insertAsset = async (
        source: string,
        assetType: 'image' | 'video',
        objectKey: string,
        metadata: Record<string, unknown>,
        media: { mimeType: string; byteSize: number; width: number; height: number; durationSeconds: number },
      ): Promise<string> => {
        const asset = await client.query<{ id: string }>(
          `INSERT INTO assets
             (workspace_id, storage_provider, bucket, object_key, asset_type, mime_type, byte_size, width, height, duration_seconds, status, metadata)
           VALUES
             ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ready', $11::jsonb)
           RETURNING id`,
          [
            workspaceId,
            storage.storageProvider,
            storageBucket,
            objectKey,
            assetType,
            media.mimeType,
            media.byteSize,
            media.width,
            media.height,
            media.durationSeconds,
            JSON.stringify(metadata),
          ],
        );
        return asset.rows[0].id;
      };

      /** 渲染并上传真实媒体；未配置对象存储时回退为占位元数据，避免任务整批失败。 */
      const publishMedia = async (input: {
        assetType: 'image' | 'video';
        objectKey: string;
        metadata: Record<string, unknown>;
        render: () => Promise<{ buffer: Buffer; mimeType: string; byteSize: number; width: number; height: number; durationSeconds: number; poster?: Buffer }>;
      }): Promise<{ assetId: string; rendered: boolean; durationSeconds: number }> => {
        try {
          const media = await input.render();
          if (storageReady) {
            await storage.putObject({ objectKey: input.objectKey, body: media.buffer, mimeType: media.mimeType, bucket: storageBucket, cacheControl: 'public, max-age=31536000, immutable' });
            if (media.poster && input.assetType === 'video') {
              const poster = await storage.putObject({
                objectKey: `${input.objectKey}.poster.png`,
                body: media.poster,
                mimeType: 'image/png',
                bucket: storageBucket,
                cacheControl: 'public, max-age=31536000, immutable',
              });
              input.metadata.posterObjectKey = poster.objectKey;
            }
          }
          const assetId = await insertAsset('generated', input.assetType, input.objectKey, input.metadata, media);
          return { assetId, rendered: true, durationSeconds: media.durationSeconds };
        } catch (error) {
          console.error('[generation] media render/upload failed', input.objectKey, error);
          input.metadata.renderError = error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
          input.metadata.renderFallback = true;
          const fallbackBuffer = input.assetType === 'image'
            ? Buffer.from('longdao-image-placeholder')
            : Buffer.from('longdao-video-placeholder');
          const fallback = input.assetType === 'image'
            ? { mimeType: 'image/png', byteSize: fallbackBuffer.byteLength, width: 720, height: 1280, durationSeconds: 0 }
            : { mimeType: 'video/mp4', byteSize: fallbackBuffer.byteLength, width: 720, height: 1280, durationSeconds: 15 };
          const assetId = await insertAsset('generated', input.assetType, input.objectKey, input.metadata, fallback);
          return { assetId, rendered: false, durationSeconds: fallback.durationSeconds };
        }
      };

      if (kind === 'batch-fission') {
        const countFromParameters = typeof parameters.count === 'number' && parameters.count > 0
          ? Math.min(Math.floor(parameters.count), 20)
          : 1;
        const variants = fissionVariantsFromOutput(structured, parameters, countFromParameters);
        const assetType = parameters.assetType === 'image' ? 'image' : 'video';
        const aiText = extractAiText(context.providerResult);

        for (let index = 0; index < variants.length; index += 1) {
          const variant = variants[index];
          const sequence = index + 1;
          const extension = assetType === 'video' ? 'mp4' : 'png';
          const objectKey = buildObjectKey({ kind: 'batch-fission', taskId, sequence, extension });
          const scene = fissionVariantToScene(variant, index, productTitle);
          const published = await publishMedia({
            assetType,
            objectKey,
            metadata: {
              ...buildMediaMetadata({
                source: 'batch-fission',
                generationTaskId: taskId,
                provider: context.provider,
                model: context.model,
                sequence,
                renderedBy: assetType === 'video' ? 'ffmpeg+sharp' : 'sharp',
              }),
              sequence,
            },
            render: () => assetType === 'video'
              ? renderProductVideo({ scenes: [scene], options: { seconds: 12, width: 720, height: 1280 } })
              : renderSceneImage({ scene, seed: `fission-${taskId}-${sequence}` }),
          });
          const assetId = published.assetId;
          outputAssetIds.push(assetId);

          const baseTitle = optionalString(parameters.title) ?? '内容裂变素材';
          const title = variant.title ?? `${baseTitle} · 裂变 ${index + 1}`;
          await client.query(
            `INSERT INTO video_materials
               (workspace_id, product_id, asset_id, title, duration_seconds, review_status, metadata)
             VALUES
               ($1, $2, $3, $4, $5, 'pending', $6::jsonb)`,
            [
              workspaceId,
              productId,
              assetId,
              title.slice(0, 255),
              Math.max(0, Math.round(published.durationSeconds)),
              JSON.stringify({
                source: 'batch-fission',
                generationTaskId: taskId,
                variantIndex: index + 1,
                provider: context.provider,
                model: context.model,
                mediaRendered: published.rendered,
                aiGenerated: Boolean(structured),
                aiContent: aiText,
                scriptHooks: variant.scriptHooks,
                spokenScript: variant.spokenScript,
                publishCopy: variant.publishCopy,
                copyrightHint: variant.copyrightHint,
              }),
            ],
          );
        }

        await completeWorkflowStepForRef(client, {
          workspaceId,
          stepType: 'fission',
          productId,
          videoId: task.videoId ?? null,
          outputRefs: { generationTaskId: taskId, materialCount: outputAssetIds.length },
        });
      } else if (kind === 'product-video') {
        const content = productVideoContentFromOutput(structured, parameters);
        const objectKey = buildObjectKey({ kind: 'product-video', taskId, extension: 'mp4' });
        const scenes = productVideoToScenes(content, productTitle);
        const seconds = content.durationSeconds ?? Math.min(45, Math.max(10, scenes.length * 8));
        const published = await publishMedia({
          assetType: 'video',
          objectKey,
          metadata: buildMediaMetadata({
            source: 'product-video',
            generationTaskId: taskId,
            provider: context.provider,
            model: context.model,
            renderedBy: 'ffmpeg+sharp',
          }),
          render: () => renderProductVideo({ scenes, options: { seconds, width: 720, height: 1280 } }),
        });
        const assetId = published.assetId;
        outputAssetIds.push(assetId);

        await client.query(
          `INSERT INTO video_materials
             (workspace_id, product_id, asset_id, title, duration_seconds, review_status, metadata)
           VALUES
             ($1, $2, $3, $4, $5, 'pending', $6::jsonb)`,
          [
            workspaceId,
            productId,
            assetId,
            content.title.slice(0, 255),
            Math.max(0, Math.round(published.durationSeconds)),
            JSON.stringify({
              source: 'product-video',
              generationTaskId: taskId,
              provider: context.provider,
              model: context.model,
              mediaRendered: published.rendered,
              aiGenerated: Boolean(structured),
              aiContent: extractAiText(context.providerResult),
              durationSeconds: content.durationSeconds,
              scriptHooks: content.scriptHooks,
              spokenScript: content.spokenScript,
              publishCopy: content.publishCopy,
              shots: content.shots,
            }),
          ],
        );
      }
      // frame-analysis / storyboard 只产出结构化文本，不生成媒体资产；
      // 结构化结果会写入 generation_versions.parameters 以便前端回显。

      const firstOutputAssetId = outputAssetIds[0] ?? null;
      await client.query(
        `UPDATE generation_tasks
            SET output_asset_id = CASE WHEN $3::uuid IS NULL THEN output_asset_id ELSE $3::uuid END,
                updated_at = now()
          WHERE id = $1
            AND workspace_id = $2`,
        [task.id, workspaceId, firstOutputAssetId],
      );

      const versionRow = await client.query<{ nextVersion: number }>(
        `SELECT coalesce(max(version), 0)::int AS "nextVersion"
           FROM generation_versions
          WHERE task_id = $1`,
        [task.id],
      );
      const version = (versionRow.rows[0]?.nextVersion ?? 0) + 1;
      const versionParameters = {
        ...parameters,
        // 记录本次生成实际注入的上游人工微调分析，便于版本回溯与审计。
        ...(context.upstreamAnalysis ? { upstreamAnalysis: context.upstreamAnalysis } : {}),
        sourceContext: {
          productId: task.productId,
          videoId: task.videoId,
          inputAssetId: task.inputAssetId,
        },
        aiStructuredOutput: structured,
        aiText: extractAiText(context.providerResult),
      };

      await client.query(
        `INSERT INTO generation_versions
           (workspace_id, task_id, version, provider, model, prompt_version,
            input_asset_ids, output_asset_ids, parameters, cost)
         VALUES
           ($1, $2, $3, $4, $5, $6, $7::uuid[], $8::uuid[], $9::jsonb, $10)`,
        [
          workspaceId,
          task.id,
          version,
          context.provider,
          context.model,
          context.promptVersion,
          inputAssetIds,
          outputAssetIds,
          JSON.stringify(versionParameters),
          context.costAmountNumber,
        ],
      );

      // 内容裂变落库后写入 Outbox：分析、归因、通知等下游服务可可靠消费。
      if (kind === 'batch-fission') {
        await insertOutboxEvent(client, {
          workspaceId,
          topic: outboxTopics.contentFission,
          eventType: outboxEventTypes.contentFissionGenerated,
          idempotencyKey: outboxIdempotencyKey('content.fission.generated', taskId),
          payload: {
            generationTaskId: taskId,
            productId,
            videoId: task.videoId ?? null,
            variantCount: outputAssetIds.length,
            assetIds: outputAssetIds,
            provider: context.provider,
            model: context.model,
          },
        });
      }
    });
  } catch (error) {
    console.error('[generation] failed to persist generation outputs', context.taskId, error);
    throw error;
  }
}
