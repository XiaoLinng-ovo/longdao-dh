import { digest as referenceAdaptationDigest } from '../infrastructure/reference-expression-blueprint.js';
import { transferCopywritingReview } from '../infrastructure/copywriting-policy.js';
import type { Job } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { taskProductBrief } from '../modules/creation-product-brief.js';
import { generationExecutionToken, withGenerationExecution } from '../infrastructure/generation-execution.js';
import { restoreGenerationInput } from '../modules/generation-input-snapshot.js';
import { readOutputCandidate,storeOutputCandidate } from '../modules/output-candidate-repository.js';
import { collectReferenceSubtitles } from '../modules/reference-subtitle-runtime.js';
import { collectEmbeddedReferenceSubtitles } from '../modules/reference-embedded-subtitle-runtime.js';
import { referenceSubtitleContext } from '../infrastructure/reference-subtitle-evidence.js';
import { outputCandidateBinding,reviewOutputCandidate } from '../modules/output-quality-service.js';
import { withOutputDeliveryRetries, outputDeliveryRetryPolicy } from '../modules/output-delivery-policy.js';
import { requireOutputReviewer } from '../modules/output-quality-policy.js';
import {recordVideoFingerprint} from '../modules/resource-video-identity.js';
import {extractVideoPoster,inspectVideoFile} from '../infrastructure/video-ingest.js';
import { archiveGenerationOrDefer } from '../modules/resource-center-recovery.js';
import { runWithTaskFailureLogging } from './task-failure-logging.js';
import { assertGenerationAccess, progressPercentage, referenceAnalysisProgress, storyboardProgress, saveGenerationProgress, saveGenerationStage, type MeasuredProgress } from './generation-progress.js';
import { assertRestoreTaskAccess } from '../infrastructure/account-closure-access.js';
import { withTaskAccess } from '../infrastructure/task-access-context.js';
import type { PoolClient } from 'pg';
import { isDatabaseConfigured, query, withTransaction } from '../infrastructure/postgres.js';
import { generationTaskTypes, type GenerationTaskType } from '../modules/generation-state.js';
import { getAiProvider } from '../infrastructure/ai-providers/index.js';
import { getConfiguredAiProvider } from '../infrastructure/ai-providers/configured-provider.js';
import { validateReferenceVideoPolicy } from '../infrastructure/reference-video-policy.js';
import { HttpError } from '../infrastructure/http.js';
import { requireTaskFunding } from '../modules/billing/service.js';
import { VideoProviderError } from '../infrastructure/ai-providers/video.js';
import { getPlatformCapabilityConfig, PlatformAiConfigurationError, taskCapability } from '../infrastructure/ai-providers/platform-config.js';
import { getEnterpriseCapabilityConfig } from '../infrastructure/ai-providers/enterprise-config.js';
import { assertVideoPlanDurations, assertVideoTargetDuration, VideoDurationError, videoClipDurations } from '../infrastructure/ai-providers/video-duration.js';
import { assertVideoGenerationPlan, validateOriginalModelDurations } from '../infrastructure/original-generation-clips.js';
import { registerMockAiProviders } from '../infrastructure/ai-providers/mock-providers.js';
import { buildPromptParameters } from '../infrastructure/ai-providers/prompt-builder.js';
import type { AiProvider, AiGenerateResult } from '../infrastructure/ai-providers/types.js';
import { completeWorkflowStepForRef } from '../modules/workflows.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { StorageOperationError } from '../infrastructure/storage-errors.js';
import { prepareVideoFrameAnalysis, readSourceVideo } from '../modules/video-frame-analysis.js';
import { speechConfig,SpeechProviderError,extractBurnedSubtitles } from '../infrastructure/ai-providers/speech.js';
import {verifyNativeSpeech} from '../infrastructure/native-transcript-verification.js';
import { ContentAdaptationError, requireContentAdaptation, trustedReferenceDuration } from '../infrastructure/original-adaptation.js';
import { OriginalSpeechError } from '../infrastructure/original-speech-errors.js';
import {preflightOriginalSpeech,speechExecutionFingerprint} from '../infrastructure/original-speech.js';
import {originalSpeechCache} from '../modules/original-speech-cache.js';
import { assertRecreationOptionBinding } from '../infrastructure/recreation-options.js';
import { readRecreationBrand } from '../modules/recreation-brand.js';
import { collectTranscriptEvidence } from '../infrastructure/transcript-evidence.js';
import { referenceTranscriptionTimeout } from '../infrastructure/ai-providers/analysis-policy.js';
import { collectChunkedTranscript } from '../modules/reference-analysis-runtime.js';
import { collectWindowedUnderstanding } from '../modules/reference-visual-runtime.js';
import { repairReferenceAudio } from '../modules/reference-audio-repair.js';
import { uncertainAcousticSegments } from '../infrastructure/reference-repair.js';
import { rememberAcousticNames } from '../modules/transcript-correction-memory.js';
import { saveQualityReport } from '../modules/generation-quality-reports.js';
import { loadProductFactPack } from '../modules/product-fact-records.js';
import { requireProductFactPack } from '../infrastructure/product-fact-pack.js';
import { referenceAnalysisPolicy, assertReferencePolicySnapshot, assertStructuredGenerationPolicy } from '../infrastructure/reference-analysis-policy.js';
import { transcriptBinding, restoreTranscriptCheckpoint } from '../infrastructure/transcript-checkpoint.js';
import { runTranscriptProofread } from '../modules/transcript-proofread-service.js';
import { prepareSourceRemix, loadRemixStoryboard } from '../modules/source-remix-service.js';
import { renderSourceRemix, validateRemixShots } from '../infrastructure/source-remix.js';
import { prepareOriginal, loadOriginalStoryboard, loadOriginalStoryboards, videoConfig, videoSettings, storyboardVideoModel } from '../modules/fission-original.js';
import { OriginalPlanValidationError, validateOriginalDuration, validateOriginalPlan, originalPlanValues, validateDistinctOriginalPlans, type OriginalPlan } from '../infrastructure/original-plan.js';
import { validateStoryboardDraft, validateStoryboardExecution } from '../infrastructure/storyboard-draft.js';
import { auditFissionFacts, FissionAuditUnavailable, fissionImageEvidence, factAuditVersion, requiredFissionFacts } from '../infrastructure/fission-facts.js';
import { generateOriginalPlans } from './original-plans.js';
import { creativeRequestProvider } from '../modules/creative-request-journal.js';
import { assertRecreationSnapshot } from '../infrastructure/recreation-policy.js';
import { filterFissionReferenceAudio, validateReferenceAudio, validateReferenceEvidence, visualOnlyReference } from '../modules/fission-reference.js';
import { assessReferenceQuality, requireReferenceQuality } from '../infrastructure/reference-quality.js';
import { referenceFailureCanDegrade } from '../infrastructure/reference-guidance.js';
import { normalizeFrameAnalysisOutput, FrameAnalysisOutputError } from './frame-analysis-output.js';
import { nativeAudioDirection, ORIGINAL_NATIVE_AUDIO,usesSavedCaptionPolicy } from '../infrastructure/original-execution.js';
import { videoRequestSpec } from '../infrastructure/ai-providers/video-request.js';
import { transcribeSpeech } from '../infrastructure/ai-providers/speech.js';
import { renderOriginalScenes, prepareProductReference, type OriginalRendered } from '../infrastructure/original-renderer.js';
import { OriginalAssemblyError } from '../infrastructure/original-assembly-integrity.js';
import { OriginalAudioError } from '../infrastructure/original-audio-integrity.js';
import { mediaTimingPolicyVersion } from '../infrastructure/original-media-timing-policy.js';
import { OriginalNativeMediaError } from '../infrastructure/original-native-media.js';
import { recordTaskFailure } from '../infrastructure/task-failure-logs.js';
import { originalShot, videoExecutionFingerprint } from '../modules/original-shot-service.js';
import { preflightOriginalShots } from '../modules/original-shot-recovery.js';
import { preflightOriginalStorage } from '../modules/original-storage-preflight.js';
import { renderProductVideo, renderSceneImage, verifyVideoRenderer } from '../infrastructure/media-renderer.js';
import { buildMediaMetadata, buildObjectKey, fissionVariantToScene, productVideoToScenes } from './media-plan.js';
import {
  extractAiText,
  extractStructuredOutput,
  fissionVariantsFromOutput,
  isRecordLike,
  normalizeParameters,
  normalizeStringArray,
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
  maxRetries: number;
  retryCount: number;
  providerResult?: ProviderResultShape | null;
  inputSnapshot?: unknown;
};

type ProductContext = {
  id: string;
  title: string;
  brand: string | null;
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
  providerRequestId?: string;
  costAmountNumber: number | null;
  costCurrency: string;
  upstreamAnalysis?: Record<string, unknown> | null;
  remix?: Awaited<ReturnType<typeof prepareSourceRemix>>;
  original?: Awaited<ReturnType<typeof prepareOriginal>>;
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
function startGenerationHeartbeat(taskId: string, workspaceId: string, timeoutSeconds: number, pipelineVersion?: unknown): () => void {
  const periodMs = Math.min(30_000, Math.max(5_000, Math.floor((timeoutSeconds * 1000) / 3)));
  const timer = setInterval(() => {
    void query(
      `UPDATE generation_tasks
          SET updated_at = now(), execution_heartbeat_at = now()
        WHERE id::text = $1
          AND workspace_id::text = $2
          AND status = 'running' AND execution_token=$3::uuid`,
      [taskId, workspaceId, generationExecutionToken()],
    ).then(async result => {
      if (pipelineVersion !== 3 || !result?.rowCount) return;
      await query(
        `UPDATE reference_analysis_runs r SET heartbeat_at=now(),lease_until=now()+$4*interval '1 second'
         FROM generation_tasks t WHERE r.task_id=t.id AND r.workspace_id=t.workspace_id
         AND t.id=$1 AND t.workspace_id=$2 AND t.execution_token=$3 AND r.owner_token=$3
         AND t.status='running' AND r.deadline_at>now() AND r.lease_until>now()`,
        [taskId,workspaceId,generationExecutionToken(),referenceAnalysisPolicy.leaseSeconds]);
    }).catch(() => undefined);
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
  providerResult?: ProviderResultShape,
): Promise<void> {
  await query(
    `UPDATE generation_tasks
        SET status = 'failed',
            provider = $3,
            model = $4,
            prompt_version = $5,
            provider_request_id = $6,
            error_code = $7,
            error_message = $8,
            provider_result = CASE WHEN $9::jsonb IS NULL THEN provider_result
              ELSE COALESCE(provider_result, '{}'::jsonb) || $9::jsonb ||
                jsonb_build_object('metadata', COALESCE(provider_result->'metadata', '{}'::jsonb) || COALESCE($9::jsonb->'metadata', '{}'::jsonb) ||
                  jsonb_strip_nulls(jsonb_build_object('progressInfo',provider_result->'metadata'->'progressInfo'))) END,
            updated_at = now()
      WHERE id::text = $1
        AND workspace_id::text = $2
        AND status = 'running' AND ($10::uuid IS NULL OR execution_token=$10)`,
    [taskId, workspaceId, provider, model, promptVersion, providerRequestId ?? null, errorCode, errorMessage.slice(0, 500), providerResult ? safeJsonStringify(providerResult) : null, generationExecutionToken()],
  );
}

async function saveAnalysisProgress(taskId: string, workspaceId: string, metadata: Record<string, unknown>, progress?: MeasuredProgress) {
  if (progress) metadata = { ...metadata, progressInfo: progress };
  const saved = await query(
    `UPDATE generation_tasks SET progress=COALESCE($3,progress),
       provider_result=COALESCE(provider_result,'{}'::jsonb) ||
         jsonb_build_object('metadata',COALESCE(provider_result->'metadata','{}'::jsonb) || $4::jsonb),
       updated_at=now() WHERE id=$1 AND workspace_id=$2 AND status='running'
       AND ($5::uuid IS NULL OR execution_token=$5) RETURNING id`,
    [taskId, workspaceId, progress ? progressPercentage(progress) : null, safeJsonStringify(metadata), generationExecutionToken()],
  );
  if (!saved?.rowCount) throw new Error('任务已停止，终止分析');
}

/**
 * 读取生成所需的真实业务上下文：商品基础信息 + 最近一期经营指标 + 源视频信息。
 * 这些字段会通过 buildPromptParameters 注入提示词，避免模型凭空编造商品事实。
 */
export async function loadGenerationContext(input: {
  workspaceId: string;
  productId?: string | null;
  videoId?: string | null;
  recreationSessionId?: string | null;
}): Promise<{ product: ProductContext | null; video: VideoContext | null }> {
  let product: ProductContext | null = null;
  if (!input.recreationSessionId && (input.productId || input.videoId) && isDatabaseConfigured()) {
    const result = await query<{
      id: string;
      title: string;
      brand: string | null;
      categoryPath: string[] | null;
      metadata: unknown;
      metrics: unknown;
    }>(
      `SELECT p.id,
              p.title,
              COALESCE(NULLIF(trim(p.metadata->>'brand'),''),NULLIF(trim(p.metadata->'rawCollection'->>'brand'),''),b.name) AS brand,
              p.category_path AS "categoryPath",
              p.metadata,
              COALESCE(m.metrics, '{}'::jsonb) AS metrics
         FROM products p
         LEFT JOIN brands b ON b.id = p.brand_id
         LEFT JOIN LATERAL (
              SELECT pm.metrics
                FROM product_metrics pm
               WHERE pm.product_id = p.id
                 AND pm.workspace_id = p.workspace_id
               ORDER BY pm.period_end DESC
               LIMIT 1
         ) m ON true
        WHERE p.id::text = COALESCE($1,(SELECT v.product_id::text FROM video_materials v
          WHERE v.id::text=$3 AND v.workspace_id::text=$2))
          AND p.workspace_id::text = $2`,
      [input.productId ?? null, input.workspaceId, input.videoId ?? null],
    );
    const row = result?.rows[0];
    if (row) {
      const metadata = isRecordLike(row.metadata) ? row.metadata : {};
      const metrics = isRecordLike(row.metrics) ? row.metrics : {};
      product = {
        id: row.id,
        title: row.title,
        brand: row.brand,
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

export async function processGenerationJob(job: Job<GenerationJobPayload>, options: { downloadProductImage?: Parameters<typeof prepareOriginal>[6] } = {}) {
  return withGenerationExecution(randomUUID(), () => runWithTaskFailureLogging('generation', job, () => withTaskAccess(
    () => assertGenerationAccess(optionalString(job.data?.taskId) ?? '', optionalString(job.data?.workspaceId) ?? ''),
    () => executeGenerationJob(job, options),
  )));
}

async function executeGenerationJob(job: Job<GenerationJobPayload>, { downloadProductImage }: { downloadProductImage?: Parameters<typeof prepareOriginal>[6] } = {}) {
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

  try { await assertRestoreTaskAccess(taskId); }
  catch (error) {
    if (!(error instanceof HttpError) || error.statusCode !== 403) throw error;
    return { taskId, workspaceId, action: 'skipped', errorCode: error.code };
  }
  const started = await query<GenerationTaskRow>(
    `UPDATE generation_tasks
        SET status = 'running',
            started_at = now(),
            execution_token = $3::uuid,
            execution_heartbeat_at = now(),
            progress = 0,
            error_code = NULL,
            error_message = NULL,
            updated_at = now()
      WHERE id::text = $1
        AND workspace_id::text = $2
        AND status = 'queued'
        AND (input_snapshot->'outputQualityPolicy'->'qualityResilienceVersion' IS NULL
          OR (input_snapshot->'outputQualityPolicy'->'qualityResilienceVersion'='2'::jsonb
            AND (input_snapshot->'outputQualityPolicy'->'outputRecoveryPolicy' IS NULL
              OR input_snapshot->'outputQualityPolicy'->'outputRecoveryPolicy'->'version'='1'::jsonb)))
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
            timeout_seconds AS "timeoutSeconds",
            max_retries AS "maxRetries", retry_count AS "retryCount",
            provider_result AS "providerResult", input_snapshot AS "inputSnapshot"`,
    [taskId, workspaceId, generationExecutionToken()],
  );
  const task = started?.rows[0];
  if (!task) {
    await job.log(`generation task ${taskId} is not queued; skipping worker update`);
    return { taskId, workspaceId, action: 'skipped' };
  }

  try {
    await assertRestoreTaskAccess(taskId);
    const allowed=await query(`SELECT 1 FROM generation_tasks t JOIN workspaces w ON w.id=t.workspace_id JOIN organizations o ON o.id=w.organization_id
      LEFT JOIN user_access_policies p ON p.user_id=t.created_by LEFT JOIN memberships m ON m.user_id=t.created_by AND m.workspace_id=t.workspace_id
      WHERE t.id=$1 AND t.workspace_id=$2 AND o.status='active' AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)
      AND EXISTS(SELECT 1 FROM users u WHERE u.id=t.created_by AND u.lifecycle_status='active')
      AND (m.status='active' OR EXISTS(SELECT 1 FROM platform_administrators a WHERE a.user_id=t.created_by))`,[taskId,workspaceId]);
    if(!allowed?.rowCount) throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED','企业或任务创建者已停用，任务停止执行');
    await withTransaction(c=>requireTaskFunding(c,taskId,workspaceId));
  } catch(error) {
    if(!(error instanceof HttpError))throw error;
    await markProviderFailure(taskId,workspaceId,'billing','unconfigured',null,error.code,error.message);
    return {taskId,workspaceId,action:'failed',errorCode:error.code,reason:error.message};
  }

  const stopHeartbeat = startGenerationHeartbeat(taskId, workspaceId, task.timeoutSeconds ?? 1800, normalizeParameters(task.parameters).analysisPipelineVersion);
  try {
  await job.updateProgress(0);
  await saveGenerationProgress(taskId, workspaceId, { kind: 'indeterminate', stage: '准备生成任务' });

  const promptVersion = optionalString(payload.promptVersion)
    ?? optionalString(task.promptVersion)
    ?? null;
  const explicitProvider = optionalString(payload.provider) ?? optionalString(task.provider) ?? null;
  const explicitModel = optionalString(payload.model) ?? optionalString(task.model) ?? null;

  // 真实大模型配置优先：已配置工作区模型时，任务上的历史 provider/model 不应覆盖它。
  let configured: Awaited<ReturnType<typeof getConfiguredAiProvider>>;
  try {
    const referenceParameters=normalizeParameters(task.parameters);
    if(jobType==='frame-analysis'&&referenceParameters.referenceNativeVideoVersion===1
      &&(referenceParameters.analysisPipelineVersion!==3||referenceParameters.referenceModelJournalVersion!==1))throw new HttpError(409,'REFERENCE_VIDEO_POLICY_INVALID');
    configured = await getConfiguredAiProvider(workspaceId, taskCapability(jobType),()=>assertGenerationAccess(taskId,workspaceId),
      jobType==='frame-analysis'&&referenceParameters.referenceNativeVideoVersion===1?validateReferenceVideoPolicy(referenceParameters.referenceVideoSemanticPolicy):undefined);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    await markProviderFailure(taskId, workspaceId, 'openai-compatible', explicitModel ?? 'unconfigured', promptVersion, error.code, error.message);
    return { taskId, workspaceId, action: 'failed', errorCode: error.code, reason: error.message };
  }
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
  const billed = Boolean((await query('SELECT 1 FROM billing_reservations WHERE task_id=$1 UNION ALL SELECT 1 FROM subscription_task_confirmations WHERE task_id=$1', [taskId]))?.rowCount);
  if (billed && (provider?.startsWith('mock-') || aiProvider?.name.startsWith('mock-'))) aiProvider = undefined;
  if (!aiProvider && !billed && process.env.NODE_ENV !== 'production') {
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
        AND status = 'running' AND execution_token=$6::uuid`,
    [taskId, workspaceId, provider, model, promptVersion, generationExecutionToken()],
  );

  if (!aiProvider) {
    const errorCode = 'AI_PROVIDER_UNAVAILABLE';
    const errorMessage = `AI provider "${provider}" is not registered or unavailable`;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage);
    await job.log(`generation task ${taskId} failed: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

  if (jobType === 'product-video' || jobType === 'batch-fission') {
    try {
      const storage = getObjectStorage();
      if (!storage.isConfigured()) throw new Error('视频生成需要配置对象存储');
      await storage.ensureBucket();
      await verifyVideoRenderer();
    } catch (error) {
      const errorCode = 'MEDIA_DEPENDENCY_UNAVAILABLE';
      const errorMessage = error instanceof Error ? error.message : String(error);
      await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage);
      await job.log(`generation task ${taskId} failed before model invocation: ${errorCode}`);
      return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
    }
  }

  const parameters = normalizeParameters(task.parameters);
  try { assertStructuredGenerationPolicy(parameters); }
  catch (error) {
    const code = error instanceof HttpError ? error.code : 'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED';
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, code, error instanceof Error ? error.message : code);
    return { taskId, workspaceId, action: 'failed', errorCode: code };
  }
  const recreationSessionId = optionalString(parameters.recreationSessionId);
  const context = await loadGenerationContext({
    workspaceId,
    productId: task.productId,
    videoId: task.videoId,
    recreationSessionId,
  });
  // frame-analysis -> manual-edit -> storyboard：把上游结构化分析显式注入提示词，
  // 保证分镜基于已确认的人工微调结果，而不是重新猜测。
  const upstreamAnalysis = await loadUpstreamAnalysis(workspaceId, parameters.analysisTaskId);
  let generationParameters = upstreamAnalysis ? { ...parameters, upstreamAnalysis } : parameters;
  let analysisEvidence: Record<string, unknown> | undefined;
  let referenceVisualInput: {frames:{timestampSeconds:number;dataUrl:string}[];sourceBytes:Buffer}|undefined;
  let remix: Awaited<ReturnType<typeof prepareSourceRemix>> | undefined;
  let original: Awaited<ReturnType<typeof prepareOriginal>> | undefined;
  let existingOriginalPlans: OriginalPlan[] = [];
  let requiredFacts: string[] = [];
  let storyboardBinding = '';
  let recreationBinding: string | undefined;
  let imageEvidence: ReturnType<typeof fissionImageEvidence> | undefined;
  let pendingStoryboard: unknown;
  if (parameters.renderMode === 'ai-original' && ['product-video','batch-fission','storyboard'].includes(jobType)) {
    try {
      recreationBinding = assertRecreationSnapshot(parameters);
      const deliveryOptions = assertRecreationOptionBinding(parameters);
      if (deliveryOptions) await readRecreationBrand(workspaceId,deliveryOptions,parameters.brandFingerprint);
      if (!configured) throw new Error('原创改编需要真实视觉与创意模型，不能使用演示输出');
      const sourceId = optionalString(task.videoId);
      if (!sourceId) throw new Error('请先选择爆款参考视频');
      if(parameters.workflowVersion===2&&typeof parameters.referenceAnalysisKey==='string') {
        const reference=await query<{id:string}>(`SELECT dep.id FROM generation_tasks dep
          JOIN fission_batch_tasks dbt ON dbt.task_id=dep.id JOIN fission_batch_tasks bt ON bt.item_id=dbt.item_id
          WHERE bt.task_id=$1 AND dep.workspace_id=$2 AND dep.idempotency_key=$3 AND dep.status IN ('succeeded','failed') AND dbt.stage='transcript'`,[taskId,workspaceId,parameters.referenceAnalysisKey]);
        if(!reference?.rows[0])throw new Error('参考视频理解尚未完成，不能生成仿写脚本');
        parameters.analysisTaskId=reference.rows[0].id;
      }
      original = task.inputSnapshot
        ? await restoreGenerationInput(workspaceId, task.inputSnapshot)
        : await prepareOriginal(workspaceId,sourceId,parameters.analysisTaskId,task.productId,recreationSessionId,parameters.workflowVersion===2,downloadProductImage,
          recreationSessionId?undefined:await taskProductBrief(workspaceId,taskId));
      if(parameters.workflowVersion===2&&(parameters.sourceAssetId!==original.source.assetId||parameters.productBriefRevision!==original.brief.revision))throw new Error('参考视频文件或商品资料已变化，请重新确认生成计划');
      if (parameters.referenceQualityPolicyVersion !== undefined) {
        const referenceQuality = assessReferenceQuality(original.evidence);
        await saveAnalysisProgress(taskId, workspaceId, { referenceQuality });
        requireReferenceQuality(original.evidence, parameters.referenceQualityPolicyVersion);
      }
      imageEvidence = fissionImageEvidence(original.images);
      if (parameters.productImageFingerprint && parameters.productImageFingerprint !== imageEvidence.fingerprint) {
        throw new HttpError(409, 'FISSION_PRODUCT_IMAGE_CHANGED', '商品参考图内容已变化，请重新创作并确认脚本');
      }
      const video = jobType === 'storyboard'
        ? { ...await videoSettings(workspaceId), model: await storyboardVideoModel(workspaceId) }
        : await videoConfig(workspaceId, parameters,taskId);
      if(!video.model)throw new HttpError(409,'VIDEO_MODEL_REQUIRED','先配置当前企业视频模型，脚本须按实际模型时长档位创作');
      if(jobType==='storyboard' && parameters.videoGenerationModel!==undefined && parameters.videoGenerationModel!==video.model)
        throw new HttpError(409,'AI_CONFIG_CHANGED','视频模型在脚本计划确认后已变化，请重新确认；未调用创意模型');
      const productFactPack=parameters.creativePolicyVersion===1&&task.productId?await loadProductFactPack(workspaceId,task.productId,original.brief,typeof parameters.productSkuKey==='string'?parameters.productSkuKey:undefined):undefined;
      if(productFactPack) {
        if(parameters.draftFirstVersion!==1)requireProductFactPack(productFactPack);
        await saveAnalysisProgress(taskId,workspaceId,{productFactPack});
      }
      if (parameters.durationSeconds !== undefined && !(jobType==='storyboard'&&parameters.workflowVersion===2)) assertVideoTargetDuration(validateOriginalDuration(parameters.durationSeconds), video.model);
      generationParameters = { renderMode:'ai-original', count:parameters.count, sourceDurationSeconds:trustedReferenceDuration(original.evidence.durationSeconds), videoGenerationModel:video.model, ...(parameters.durationSeconds === undefined ? {} : { durationSeconds: validateOriginalDuration(parameters.durationSeconds) }), productBrief:original.brief, creativeMethod:original.method, sourceEvidence:original.evidence,
        ...(recreationSessionId ? { recreationSessionId } : {}),
        ...(parameters.storyboardRepairSource ? { storyboardRepairSource: parameters.storyboardRepairSource } : {}),
        ...(parameters.creativePolicyVersion===1?{creativePolicyVersion:1}:{}),
        ...(parameters.scriptExpressivenessVersion===1?{scriptExpressivenessVersion:1}:{}),
        ...(parameters.structuredOutputVersion===1?{structuredOutputVersion:1}:{}),
        ...(parameters.generationContractVersion===1?{generationContractVersion:1}:{}),
        ...(parameters.evidenceReferenceVersion===1?{evidenceReferenceVersion:1}:{}),
        ...(parameters.creativeEfficiencyVersion===1?{creativeEfficiencyVersion:1}:{}),
        ...(parameters.draftFirstVersion===1?{draftFirstVersion:1,cachedComprehensiveBrief:parameters.cachedComprehensiveBrief,
          previousComprehensiveBrief:parameters.previousComprehensiveBrief, rejectionFeedback:parameters.rejectionFeedback,
          comprehensivePromptRevision:parameters.comprehensivePromptRevision??0,
          productImageFingerprint:imageEvidence.fingerprint,creativeModelFingerprint:configured?.cacheFingerprint}:{}),
        ...(parameters.copywritingPolicyVersion===1?{copywritingPolicyVersion:1}:{}),
        ...(parameters.referenceAdaptationVersion===1?{referenceAdaptationVersion:1}:{}),
        ...(typeof parameters.systemPrompt==='string'?{systemPrompt:parameters.systemPrompt}:{}),
        ...(typeof parameters.userPrompt==='string'?{userPrompt:parameters.userPrompt}:{}),
        ...(parameters.directorPlanVersion===1?{directorPlanVersion:1}:{}),
        ...(typeof parameters.productSkuKey==='string'?{productSkuKey:parameters.productSkuKey}:{}),
        ...(productFactPack?{productFactPack}:{}),
        visualFrames:imageEvidence.visualFrames, ...(recreationBinding ? { recreationPolicy: parameters.recreationPolicy } : {}),
        ...(deliveryOptions ? { recreationOptions: deliveryOptions } : {}) };
      if(jobType==='batch-fission' || (jobType==='storyboard' && parameters.appendStoryboard === true)) {
        if (!(jobType==='batch-fission' && isRecordLike(parameters.confirmedStoryboard))) existingOriginalPlans=await loadOriginalStoryboards(workspaceId,parameters.storyboardTaskId,parameters.analysisTaskId,original.source.videoId,original.brief,original.evidence,generationParameters.durationSeconds as number | undefined);
        if(jobType==='batch-fission' && isRecordLike(parameters.confirmedStoryboard))existingOriginalPlans=originalPlanValues(parameters.confirmedStoryboard).map(value=>(parameters.draftFirstVersion===1?validateStoryboardExecution:validateOriginalPlan)(value,original!.brief,
          isRecordLike(original!.evidence.transcript)?String(original!.evidence.transcript.text??''):'',
          Array.isArray(original!.evidence.shotMatches)?original!.evidence.shotMatches.filter(isRecordLike).map(s=>String(s.visual??'')):[],generationParameters.durationSeconds as number|undefined,parameters.recreationOptions));
        if(parameters.draftFirstVersion!==1)for(const plan of existingOriginalPlans)requireContentAdaptation(plan,parameters.adaptationPolicyVersion,trustedReferenceDuration(original.evidence.durationSeconds));
      }
      if(jobType==='storyboard'&&parameters.workflowVersion===2) {
        requiredFacts=requiredFissionFacts(parameters.requiredFacts);
        generationParameters.requiredFacts=requiredFacts;
        const checkpoint=task.providerResult?.metadata?.storyboardCheckpoint;
        storyboardBinding=JSON.stringify([original.source.assetId,original.brief.revision,original.analysisTaskId,original.evidence.transcriptRevision,parameters.durationSeconds,requiredFacts,factAuditVersion,parameters.adaptationPolicyVersion??null,imageEvidence.fingerprint,...(recreationBinding?[recreationBinding]:[])]);
        if(parameters.creativePolicyVersion===1)storyboardBinding=JSON.stringify([storyboardBinding,1,model,configured?.cacheFingerprint??'']);
        if(parameters.structuredOutputVersion===1)storyboardBinding=JSON.stringify([storyboardBinding,'structured-output-v1']);
        if(parameters.generationContractVersion===1)storyboardBinding=JSON.stringify([storyboardBinding,'generation-contract-v1']);
        if(parameters.evidenceReferenceVersion===1)storyboardBinding=JSON.stringify([storyboardBinding,'evidence-reference-v1']);
        if(parameters.copywritingPolicyVersion===1)storyboardBinding=JSON.stringify([storyboardBinding,'copywriting-v1']);
        if(parameters.referenceAdaptationVersion===1)storyboardBinding=JSON.stringify([storyboardBinding,'reference-adaptation-v1',referenceAdaptationDigest(original.evidence),video.model,videoClipDurations(video.model),parameters.systemPrompt??'',parameters.userPrompt??'']);
        if(productFactPack)storyboardBinding=JSON.stringify([storyboardBinding,productFactPack.fingerprint]);
        if(parameters.draftFirstVersion===1)storyboardBinding=JSON.stringify([storyboardBinding,'draft-first-v1',parameters.cachedComprehensiveBrief??null]);
        if(isRecordLike(checkpoint)&&checkpoint.binding===storyboardBinding&&Array.isArray(checkpoint.variants)) {
          existingOriginalPlans=checkpoint.variants.map(value=>parameters.draftFirstVersion===1?validateStoryboardDraft(value,original!.brief):validateOriginalPlan(value,original!.brief,
            isRecordLike(original!.evidence.transcript)?String(original!.evidence.transcript.text??''):'',
            Array.isArray(original!.evidence.shotMatches)?original!.evidence.shotMatches.filter(isRecordLike).map(s=>String(s.visual??'')):[],generationParameters.durationSeconds as number|undefined,parameters.recreationOptions));
          if(parameters.draftFirstVersion!==1) {
            validateDistinctOriginalPlans(existingOriginalPlans);
            for(const plan of existingOriginalPlans) requireContentAdaptation(plan,parameters.adaptationPolicyVersion,trustedReferenceDuration(original.evidence.durationSeconds));
          }
        }
        const pending=task.providerResult?.metadata?.pendingStoryboard;
        if(isRecordLike(pending)&&pending.binding===storyboardBinding&&pending.index===existingOriginalPlans.length) pendingStoryboard=pending.plan;
      }
      task.inputAssetId=original.source.assetId;task.videoId=original.source.videoId;
    } catch(error) {
      const errorCode = error instanceof VideoDurationError || error instanceof HttpError || error instanceof FissionAuditUnavailable ? error.code : 'ORIGINAL_NOT_READY';
      await markProviderFailure(taskId,workspaceId,provider,model,promptVersion,errorCode,error instanceof Error?error.message:'原创生成准备失败');
      return {taskId,workspaceId,action:'failed',errorCode};
    }
  }
  if (parameters.renderMode === 'source-remix' && ['product-video', 'batch-fission', 'storyboard'].includes(jobType)) {
    try {
      if (!configured) throw new Error('原素材剪辑需要真实模型，不能使用演示脚本');
      const source = isRecordLike(parameters.sourceVideo) ? parameters.sourceVideo : {};
      const sourceId = optionalString(task.videoId) ?? optionalString(source.id);
      if (!sourceId) throw new Error('尚未选择原视频');
      remix = await prepareSourceRemix(workspaceId, sourceId, parameters.analysisTaskId, task.productId);
      generationParameters = { ...generationParameters, messages: undefined, visualFrames: [], sourceEvidence: remix.evidence };
      if (jobType === 'batch-fission') generationParameters = { ...generationParameters,
        confirmedStoryboard: await loadRemixStoryboard(workspaceId, parameters.storyboardTaskId, parameters.analysisTaskId, remix.source.videoId, remix.evidence.transcriptRevision) };
      task.inputAssetId = remix.source.assetId; task.videoId = remix.source.videoId;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, 'SOURCE_REMIX_NOT_READY', errorMessage);
      return { taskId, workspaceId, action: 'failed', errorCode: 'SOURCE_REMIX_NOT_READY' };
    }
  }
  if (jobType === 'frame-analysis') {
    try {assertReferencePolicySnapshot(parameters);}
    catch(error) {
      const code=error instanceof HttpError?error.code:'REFERENCE_POLICY_SNAPSHOT_UNSUPPORTED';
      await markProviderFailure(taskId,workspaceId,provider,model,promptVersion,code,error instanceof Error?error.message:code);
      return{taskId,workspaceId,action:'failed',errorCode:code};
    }
    // Visual inputs must come from workspace-owned source bytes, never client-supplied images.
    generationParameters = { ...generationParameters, messages: undefined, visualFrames: [], analysisEvidence: undefined };
    if (parameters.transcribeAudio === true && parameters.analysisBasis !== 'video-frames') {
      await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, 'SOURCE_VIDEO_FILE_REQUIRED', '口播转写必须读取真实原视频，不能仅分析网页链接');
      return { taskId, workspaceId, action: 'failed', errorCode: 'SOURCE_VIDEO_FILE_REQUIRED' };
    }
    if (parameters.analysisBasis === 'video-frames') {
      try {
        if (!configured) throw Object.assign(new Error('原视频画面分析需要配置真实的视觉模型，不能使用演示模型'), { code: 'VISION_MODEL_REQUIRED' });
        const source = isRecordLike(parameters.sourceVideo) ? parameters.sourceVideo : {};
        const sourceId = optionalString(task.videoId) ?? optionalString(source.id);
        if (!sourceId) throw Object.assign(new Error('未选择可读取的原视频素材'), { code: 'SOURCE_VIDEO_FILE_REQUIRED' });
        await saveAnalysisProgress(taskId, workspaceId, { analysisStage: 'reading', analysisEvidence: null, providerFailure: null }, referenceAnalysisProgress('reading', parameters.transcribeAudio === true));
        const prepared = await prepareVideoFrameAnalysis(workspaceId, taskId, sourceId, parameters.workflowVersion===2, task.providerResult?.metadata?.frameCheckpoint, parameters.analysisPipelineVersion===3,parameters.referenceSamplingVersion===2?2:1,parameters.referenceMotionVersion===1);
        if(parameters.analysisPipelineVersion===3)referenceVisualInput={frames:prepared.visualFrames,sourceBytes:prepared.sourceBytes};
        if(parameters.workflowVersion===2) await saveAnalysisProgress(taskId,workspaceId,{frameCheckpoint:prepared.evidence,framesReused:prepared.framesReused});
        task.inputAssetId = prepared.evidence.inputAssetId;
        task.videoId = prepared.evidence.videoId;
        analysisEvidence = prepared.evidence;
        let subtitleEvidence:Record<string,unknown>|undefined;
        const loadSubtitles=async()=>{
          if(subtitleEvidence)return subtitleEvidence;
          const embeddedTrack=parameters.referenceEmbeddedSubtitleVersion===1?await collectEmbeddedReferenceSubtitles({workspaceId,taskId,
            bytes:prepared.sourceBytes,duration:Number(prepared.evidence.durationSeconds)}):undefined;
          let config;
          try{config=await speechConfig(workspaceId);}catch(error){
            if(!isRecordLike(error)||error.code!=='SPEECH_NOT_CONFIGURED')throw error;
            return subtitleEvidence={version:1,status:'unavailable',reason:'SPEECH_NOT_CONFIGURED',...(embeddedTrack?{embeddedTrack}:{})};
          }
          const ocr=await collectReferenceSubtitles({workspaceId,taskId,videoId:prepared.evidence.videoId,assetId:prepared.evidence.inputAssetId,
            bytes:prepared.sourceBytes,duration:Number(prepared.evidence.durationSeconds),config});
          return subtitleEvidence={...ocr,...(embeddedTrack?{embeddedTrack}:{})};
        };
        if(parameters.workflowVersion===2&&parameters.sourceAssetId!==prepared.evidence.inputAssetId)throw new Error('参考视频文件已变化，请重新确认生成计划');
        if(parameters.workflowVersion===2&&!prepared.evidence.hasAudioTrack) {
          analysisEvidence=filterFissionReferenceAudio({...analysisEvidence,audioAnalyzed:true,noSpeech:true,noSpeechReason:'no-audio-track',transcriptSource:'no-audio-track'});
        } else if (parameters.transcribeAudio === true) {
          try {
            const config = await speechConfig(workspaceId);
            const duration = Number(prepared.evidence.durationSeconds);
            const binding = transcriptBinding(prepared.sourceBytes, prepared.evidence.videoId, prepared.evidence.inputAssetId, duration, config);
            const checkpoint = task.providerResult?.metadata?.transcriptCheckpoint;
            const cached = restoreTranscriptCheckpoint(checkpoint, binding, duration);
            await saveAnalysisProgress(taskId, workspaceId, { analysisStage: 'transcribing', transcriptCheckpoint: cached ? checkpoint : null }, referenceAnalysisProgress('transcribing', true));
            const speech = parameters.analysisPipelineVersion === 3
              ? await collectChunkedTranscript({ taskId,workspaceId,videoId:prepared.evidence.videoId,assetId:prepared.evidence.inputAssetId,
                bytes:prepared.sourceBytes,duration,config,...(parameters.referenceNativeSilenceVersion===1?{nativeSilenceVersion:1 as const}:{}),...(parameters.referenceBoundaryRecoveryVersion===1?{boundaryRecoveryVersion:1 as const}:{}),onProgress:async value=>{
                  await saveAnalysisProgress(taskId,workspaceId,{analysisStage:'transcribing',audioChunks:value},
                    {kind:'units',stage:'分段识别参考口播',completed:value.completed,total:value.total,unit:'片段'});
                } })
              : cached ? { audioAnalyzed: true, transcript: cached, asrTranscript: cached, transcriptReviewRequired: true, transcriptSource: 'asr' }
              : await collectTranscriptEvidence(prepared.sourceBytes, duration, config,
                parameters.workflowVersion === 2 ? referenceTranscriptionTimeout(duration) : undefined);
            analysisEvidence = { ...analysisEvidence, ...speech };
            const subtitleObservations=parameters.analysisPipelineVersion===3&&parameters.referenceSubtitleVersion===1?
              referenceSubtitleContext(await loadSubtitles(),duration):undefined;
            if(subtitleEvidence)analysisEvidence={...analysisEvidence,subtitleEvidence};
            if(!('noSpeech'in speech&&speech.noSpeech===true)){
            await saveAnalysisProgress(taskId, workspaceId, {
              analysisStage: 'proofreading', analysisEvidence,
              transcriptCheckpoint: { binding, transcript: speech.asrTranscript }, transcriptReused: Boolean(cached),
            }, referenceAnalysisProgress('proofreading', true));
            let checked = await runTranscriptProofread({ workspaceId, taskId, transcript: speech.asrTranscript, product: context.product, video: context.video,subtitleObservations },
              task.providerResult?.metadata?.proofreadCheckpoint,parameters.referenceProofreadJournalVersion===1?{version:1,sourceBinding:binding,phase:'initial'}:undefined);
            const initialProofread=checked;
            if(parameters.analysisPipelineVersion===3) {
              const existing=new Set(checked.report.issues.filter(issue=>issue.kind==='recognition').map(issue=>issue.index));
              const acoustic=uncertainAcousticSegments(speech.asrTranscript.segments).filter(index=>!existing.has(index));
              if(acoustic.length)checked={...checked,report:{...checked.report,issues:[...checked.report.issues,
                ...acoustic.map(index=>({index,kind:'recognition' as const,message:'原始识别声学置信证据不足，需局部重听确认'}))]}};
            }
            if(parameters.analysisPipelineVersion===3 && checked.report.status==='completed' && checked.report.issues.some(issue=>issue.kind==='recognition')) {
              const repaired=await repairReferenceAudio({taskId,workspaceId,bytes:prepared.sourceBytes,duration,config,
                ...(parameters.referenceSecondaryAsrVersion===1?{secondaryAsrVersion:1 as const}:{}),
                transcript:{...checked.transcript,text:checked.transcript.text??checked.transcript.segments.map(segment=>segment.text).join(' ')},report:checked.report});
              await saveAnalysisProgress(taskId,workspaceId,{audioRepairs:repaired.repairs,audioRepairBudgetExceeded:repaired.budgetExceeded});
              const supported=new Set(repaired.supportedIndices);
              const needsReview=repaired.changed||supported.size>0;
              if(needsReview){
                const unresolved=parameters.referenceSecondaryAsrVersion===1?checked.report.issues.filter(issue=>issue.kind==='recognition'&&!supported.has(issue.index)):[];
                const acousticObservations=parameters.referenceSecondaryAsrVersion===1?{version:1,segments:repaired.repairs.filter(repair=>supported.has(Number(repair.index))).map(repair=>({
                  index:repair.index,original:repair.original,confirmedText:repair.candidate,engine:repair.engine,highConfidence:repair.highConfidence,tokensPreserved:repair.tokensPreserved}))}:undefined;
                checked=await runTranscriptProofread({workspaceId,taskId,transcript:repaired.transcript,product:context.product,video:context.video,subtitleObservations,acousticObservations},
                  task.providerResult?.metadata?.repairedProofreadCheckpoint,parameters.referenceProofreadJournalVersion===1?{version:1,sourceBinding:binding,phase:'repaired'}:undefined);
                await saveAnalysisProgress(taskId,workspaceId,{repairedProofreadCheckpoint:checked.checkpoint,repairedProofreadReused:checked.reused,repairedProofreadDurationMs:checked.durationMs});
                const remaining=new Set(checked.report.issues.filter(issue=>issue.kind==='recognition').map(issue=>issue.index));
                checked={...checked,report:{...checked.report,issues:[...checked.report.issues,...unresolved.filter(issue=>!remaining.has(issue.index))]}};
              }
              if(repaired.changed&&checked.report.status==='completed')await rememberAcousticNames({workspaceId,taskId,
                product:context.product,source:prepared.sourceBytes,before:speech.asrTranscript,after:checked.transcript,
                repairs:repaired.repairs,issues:checked.report.issues});
            }
            analysisEvidence = { ...analysisEvidence, transcript: checked.transcript, transcriptProofread: checked.report, transcriptSource: 'proofread' };
            await saveAnalysisProgress(taskId, workspaceId, {
              analysisEvidence, proofreadCheckpoint: initialProofread.checkpoint, proofreadReused: initialProofread.reused, proofreadDurationMs: initialProofread.durationMs,
            });
            }
            if (parameters.workflowVersion === 2) {
              analysisEvidence = filterFissionReferenceAudio(analysisEvidence);
              validateReferenceAudio(analysisEvidence);
            }
            await saveAnalysisProgress(taskId, workspaceId, {
              analysisStage: 'matching', analysisEvidence,
              transcriptCheckpoint: { binding, transcript: speech.asrTranscript }, transcriptReused: Boolean(cached),
            }, referenceAnalysisProgress('matching', true));
          } catch (error) {
            const code = isRecordLike(error) ? optionalString(error.code) ?? '' : '';
            if (parameters.workflowVersion !== 2 || !(referenceFailureCanDegrade(code) || code === 'PLATFORM_AI_SOURCE_UNAVAILABLE')) throw error;
            await assertGenerationAccess(taskId, workspaceId);
            const cause = error instanceof Error ? error.cause : undefined;
            const reason = isRecordLike(cause) ? optionalString(cause.code) ?? code : code;
            analysisEvidence = visualOnlyReference(analysisEvidence, reason);
            await saveAnalysisProgress(taskId, workspaceId, { analysisStage: 'matching', analysisEvidence,
              referenceCoverage: analysisEvidence.referenceCoverage }, referenceAnalysisProgress('matching', true));
          }
        }
        if(parameters.analysisPipelineVersion===3&&parameters.referenceSubtitleVersion===1) {
          analysisEvidence={...analysisEvidence,subtitleEvidence:await loadSubtitles()};
          await saveAnalysisProgress(taskId,workspaceId,{analysisEvidence,analysisStage:'matching'});
        }
        if (parameters.workflowVersion === 2 && parameters.transcribeAudio !== true && prepared.evidence.hasAudioTrack) {
          analysisEvidence = visualOnlyReference(analysisEvidence, 'REFERENCE_AUDIO_SKIPPED');
        }
        if (parameters.workflowVersion === 2) validateReferenceAudio(analysisEvidence);
        generationParameters = { ...generationParameters, visualFrames: prepared.visualFrames, analysisEvidence };
        if (parameters.workflowVersion === 2) await saveAnalysisProgress(taskId,workspaceId,{referenceCoverage:analysisEvidence.referenceCoverage});
        await saveGenerationProgress(taskId, workspaceId, referenceAnalysisProgress('analyzing', parameters.transcribeAudio === true));
      } catch (error) {
        const errorCode = isRecordLike(error) ? optionalString(error.code) ?? 'VIDEO_FRAME_EXTRACTION_FAILED' : 'VIDEO_FRAME_EXTRACTION_FAILED';
        const errorMessage = error instanceof Error ? error.message : String(error);
        await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage,undefined,
          analysisEvidence ? {metadata:{analysisEvidence,qualityStatus:'insufficient'}} : undefined);
        await job.log(`generation task ${taskId} failed before model invocation: ${errorCode}`);
        return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage };
      }
    }
  }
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

  await saveGenerationStage(taskId, workspaceId, jobType === 'frame-analysis' ? '等待参考视频理解结果' : jobType === 'storyboard' ? '等待新脚本生成结果' : '准备生成视频内容');
  let result: AiGenerateResult;
  const originalResume = original && jobType !== 'storyboard' ? {
    productRevision: original.brief.revision,
    analysisTaskId: parameters.analysisTaskId,
    storyboardTaskId: parameters.storyboardTaskId,
    transcriptRevision: original.evidence.transcriptRevision ?? null,
    sourceAssetId: original.source.assetId,
    count: jobType === 'batch-fission' ? Number(parameters.count) : 1,
    ...(parameters.durationSeconds === undefined ? {} : { durationSeconds: parameters.durationSeconds }),
    ...(parameters.storyboardVariantIndex === undefined ? {} : { storyboardVariantIndex: parameters.storyboardVariantIndex }),
    ...(parameters.audioMode ? { audioMode: parameters.audioMode, executionPolicy: parameters.executionPolicy } : {}),
    ...(parameters.confirmedStoryboard === undefined ? {} : { confirmedStoryboard: JSON.stringify(parameters.confirmedStoryboard) }),
    ...(parameters.adaptationPolicyVersion===undefined?{}:{adaptationPolicyVersion:parameters.adaptationPolicyVersion,speechFingerprint:parameters.speechFingerprint??null}),
    ...(recreationBinding ? { recreationBinding } : {}),
  } : null;
  try {
    const cachedResult = originalResume && task.providerResult;
    const cachedBinding = cachedResult && isRecordLike(cachedResult.metadata) ? cachedResult.metadata.originalResume : null;
    if (cachedBinding && (!isRecordLike(cachedBinding) || Object.entries(originalResume!).some(([key, value]) => cachedBinding[key] !== value))) {
      throw new Error('商品或参考分镜已变化，请重新创建原创生成任务');
    }
    const storyboard = original && jobType === 'product-video'
      ? parameters.confirmedStoryboard && isRecordLike(parameters.confirmedStoryboard)
        ? (() => {
          const values = originalPlanValues(parameters.confirmedStoryboard).map(value => (parameters.draftFirstVersion===1?validateStoryboardExecution:validateOriginalPlan)(value, original.brief, isRecordLike(original.evidence.transcript) ? String(original.evidence.transcript.text ?? '') : '', Array.isArray(original.evidence.shotMatches) ? original.evidence.shotMatches.filter(isRecordLike).map(shot => String(shot.visual ?? '')) : [], generationParameters.durationSeconds as number | undefined,parameters.recreationOptions));
          const variant = parameters.storyboardVariantIndex === undefined ? 0 : Number(parameters.storyboardVariantIndex);
          if (!Number.isInteger(variant) || variant < 0 || variant >= values.length) throw new Error('所选分镜版本不存在，请重新确认');
          return values[variant];
        })()
        : await loadOriginalStoryboard(workspaceId,parameters.storyboardTaskId,parameters.analysisTaskId,original.source.videoId,original.brief,original.evidence,generationParameters.durationSeconds as number | undefined,parameters.storyboardVariantIndex as number | undefined)
      : remix && jobType === 'product-video' ? await loadRemixStoryboard(workspaceId, parameters.storyboardTaskId, parameters.analysisTaskId, remix.source.videoId, remix.evidence.transcriptRevision) : null;
    const generationInput = {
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
    };
    let creativeVariant=existingOriginalPlans.length+1;
    let completedCreativeSteps=parameters.draftFirstVersion===1?(existingOriginalPlans.length?existingOriginalPlans.length+1:0):existingOriginalPlans.length*3;
    const creativeProgress=(phase:'concept'|'script'|'audit'|'checked',variant=creativeVariant,stage?:string):MeasuredProgress=>{
      if(parameters.draftFirstVersion===1) {
        completedCreativeSteps=Math.max(completedCreativeSteps,phase==='concept'?0:phase==='script'?variant:variant+1);
        return {kind:'units',stage:stage??(phase==='concept'?(variant===1?'整合综合创作提示词':`准备第 ${variant} 版分镜`):phase==='script'?`生成第 ${variant}/${parameters.count??1} 版可编辑分镜`:'保存分镜草稿'),
          completed:completedCreativeSteps,total:Number(parameters.count??1)+2,unit:'步'};
      }
      const info=storyboardProgress(variant,Number(parameters.count??1),phase,stage);
      if(info.kind==='units'){completedCreativeSteps=Math.max(completedCreativeSteps,info.completed);info.completed=completedCreativeSteps;}
      return info;
    };
    const progressProvider:AiProvider={name:aiProvider.name,capabilities:aiProvider.capabilities,generate:async input=>{
      await saveGenerationProgress(taskId,workspaceId,creativeProgress(input.taskType==='creative-screening'?'concept':'script'));
      return aiProvider.generate(input);
    }};
    const creativeScope={workspaceId,taskId,binding:storyboardBinding,variant:()=>creativeVariant};
    const creativeProvider=parameters.creativePolicyVersion===1?creativeRequestProvider(progressProvider,creativeScope):progressProvider;
    const creativeAuditProvider=parameters.creativePolicyVersion===1?creativeRequestProvider(aiProvider,{...creativeScope,stage:'audit'}):aiProvider;
    if(original && storyboard && 'shots' in storyboard && parameters.draftFirstVersion!==1) requireContentAdaptation(storyboard,parameters.adaptationPolicyVersion,trustedReferenceDuration(original.evidence.durationSeconds));
    result = cachedBinding && cachedResult ? { status: 'succeeded', outputReferences: cachedResult.outputReferences ?? undefined, metadata: cachedResult.metadata ?? undefined }
      : storyboard ? { status: 'succeeded', outputReferences: { structured: storyboard }, metadata: { storyboardTaskId: parameters.storyboardTaskId } }
      : original && ['storyboard', 'batch-fission'].includes(jobType)
        ? await generateOriginalPlans(creativeProvider, generationInput, Number(parameters.count ?? 1), existingOriginalPlans, async index => {
          creativeVariant=index;
          await saveGenerationProgress(taskId, workspaceId, creativeProgress('concept',index));
        }, original&&parameters.workflowVersion===2 ? async variants=>{
          const checked=variants.map(value=>parameters.draftFirstVersion===1?validateStoryboardDraft(value,original!.brief):validateOriginalPlan(value,original!.brief,
            isRecordLike(original!.evidence.transcript)?String(original!.evidence.transcript.text??''):'',
            Array.isArray(original!.evidence.shotMatches)?original!.evidence.shotMatches.filter(isRecordLike).map(s=>String(s.visual??'')):[],generationParameters.durationSeconds as number|undefined,parameters.recreationOptions));
          if(parameters.draftFirstVersion!==1)validateDistinctOriginalPlans(checked);
          existingOriginalPlans=checked;
          await saveAnalysisProgress(taskId,workspaceId,{storyboardCheckpoint:{
            binding:storyboardBinding,variants:checked},pendingStoryboard:null});
          await saveGenerationProgress(taskId, workspaceId, creativeProgress('checked',checked.length));
        }:undefined, storyboardBinding && parameters.draftFirstVersion!==1 ? async (value,index)=>{
          const validate=(candidate:unknown)=>validateOriginalPlan(candidate,original!.brief,
            isRecordLike(original!.evidence.transcript)?String(original!.evidence.transcript.text??''):'',
            Array.isArray(original!.evidence.shotMatches)?original!.evidence.shotMatches.filter(isRecordLike).map(s=>String(s.visual??'')):[],generationParameters.durationSeconds as number|undefined,parameters.recreationOptions);
          const plan=validate(value);
          validateOriginalModelDurations([plan], String(generationParameters.videoGenerationModel));
          if(parameters.directorPlanVersion===1&&plan.shots.some(shot=>!shot.shotPlan))throw new OriginalPlanValidationError('新导演策略要求每个镜头提供完整shotPlan，不接受第二份自由提示词替代动作和运镜计划');
          requireContentAdaptation(plan, parameters.adaptationPolicyVersion, trustedReferenceDuration(original!.evidence.durationSeconds));
          // An explicitly copied retry keeps its original catalog scope and paid request hashes.
          const auditEvidenceScope = typeof task.providerResult?.metadata?.auditEvidenceScope === 'string' ? task.providerResult.metadata.auditEvidenceScope : taskId;
          await saveAnalysisProgress(taskId,workspaceId,{pendingStoryboard:{binding:storyboardBinding,index,plan},
            ...(parameters.evidenceReferenceVersion===1?{auditEvidenceScope}:{})},
            creativeProgress('audit',index+1));
          let reviewEvidence:Record<string,unknown>|undefined;
          const audited=await auditFissionFacts(creativeAuditProvider,generationInput,original!.brief,plan,requiredFacts,imageEvidence!,{allowVisualAdjustment:parameters.directorPlanVersion!==1,deliverySettings:parameters.recreationOptions,
            creativeReview:parameters.creativePolicyVersion===1,previousPlans:existingOriginalPlans,productFactPack:generationParameters.productFactPack,creativeInstructions:promptParameters.creativeInstructions,
            allowUserRequiredClaims: Boolean(parameters.recreationSessionId),
            structuredOutputVersion:parameters.structuredOutputVersion===1?1:undefined,
            evidenceReferenceVersion:parameters.evidenceReferenceVersion===1?1:undefined,
            copywritingPolicyVersion:parameters.copywritingPolicyVersion===1?1:undefined,
            creativeEfficiencyVersion:parameters.creativeEfficiencyVersion===1?1:undefined,
            evidenceScope:auditEvidenceScope,
            onRecovery:async recovery=>{await saveAnalysisProgress(taskId,workspaceId,{auditFormatRecovery:{variantIndex:index+1,...recovery}},
              creativeProgress('audit',index+1,`第 ${index+1} 版脚本已保留，正在修复审核格式（第 ${recovery.attempt} 次审核）`));},
            ...(parameters.creativePolicyVersion===1?{onReview:async report=>{reviewEvidence=report;await saveQualityReport({workspaceId,taskId,stage:'creative',policyVersion:1,subject:plan,
              decision:report.approved===true?'not-assessed':'insufficient',report});}}:{})});
          const reviewed=validate(audited);
          transferCopywritingReview(audited,reviewed);
          if(reviewEvidence)await saveQualityReport({workspaceId,taskId,stage:'creative',policyVersion:1,subject:plan,
            decision:reviewed.claimWarnings?.length?'qualified-with-warnings':'qualified',report:reviewEvidence});
          return reviewed;
        }:undefined, pendingStoryboard, storyboardBinding ? async () => {
          await saveAnalysisProgress(taskId,workspaceId,{pendingStoryboard:null});
        }:undefined, parameters.creativePolicyVersion===1 ? {
          saved:isRecordLike(task.providerResult?.metadata?.creativeCheckpoint)&&task.providerResult.metadata.creativeCheckpoint.binding===storyboardBinding
            ?task.providerResult.metadata.creativeCheckpoint.value:undefined,
          save:async value=>{await saveAnalysisProgress(taskId,workspaceId,{creativeCheckpoint:{binding:storyboardBinding,value}});},
        }:undefined)
        : parameters.analysisPipelineVersion===3 && jobType==='frame-analysis' && referenceVisualInput && analysisEvidence
          ? await collectWindowedUnderstanding({provider:aiProvider,generation:generationInput,evidence:analysisEvidence,...referenceVisualInput,configurationFingerprint:configured?.cacheFingerprint,
            onProgress:async value=>{await saveAnalysisProgress(taskId,workspaceId,{analysisStage:'analyzing',...(value.phase==='fusion'?{narrativeFusion:value}:{visualWindows:value})},
              {kind:'units',stage:value.phase==='fusion'?'融合全片叙事与证据':'分窗口理解原片画面',completed:value.completed,total:value.total,unit:value.phase==='fusion'?'步骤':'窗口'});}})
          : await aiProvider.generate(generationInput);
  } catch (error) {
    const providerError = isRecordLike(error) ? error : {};
    const errorCode = optionalString(providerError.code) ?? 'AI_PROVIDER_UNAVAILABLE';
    const detail = error instanceof Error ? error.message : optionalString(providerError.message) ?? `AI provider "${provider}" failed`;
    const errorMessage = analysisEvidence?.audioAnalyzed === true ? `已保留参考分析检查点，后续画面理解调用失败。${detail}` : detail;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage);
    await job.log(`generation task ${taskId} provider error: ${errorCode}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

  if (result.status !== 'succeeded') {
    const metadata = result.metadata ?? {};
    const errorCode = optionalString(metadata.errorCode) ?? 'AI_PROVIDER_FAILED';
    const detail = optionalString(metadata.errorMessage) ?? `AI provider "${provider}" returned a failed result`;
    const errorMessage = analysisEvidence?.audioAnalyzed === true ? `已保留参考分析检查点，后续画面理解调用失败。${detail}` : detail;
    const providerFailure = {
      errorCode,
      httpStatus: metadata.httpStatus,
      attempts: metadata.attempts,
      timeoutMs: metadata.timeoutMs,
      headerDurationMs: metadata.headerDurationMs,
      ...(provider === 'openai-compatible' ? {
        gateway: metadata.gateway,
        networkCode: metadata.networkCode,
        phase: metadata.phase,
        attemptDurationMs: metadata.attemptDurationMs,
      } : {}),
    };
    if (jobType === 'frame-analysis') await saveAnalysisProgress(taskId, workspaceId, { providerFailure });
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage, result.providerRequestId, { metadata: { ...metadata, providerFailure } });
    await job.log(`generation task ${taskId} provider failed result: ${errorCode} ${JSON.stringify(providerFailure)}`);
    return { taskId, workspaceId, action: 'failed', errorCode, reason: errorMessage, provider, model };
  }

  if (jobType === 'frame-analysis') {
    try {
      const structured = extractStructuredOutput({ outputReferences: result.outputReferences ?? null });
      const output = parameters.workflowVersion === 2 ? validateReferenceEvidence({analysisEvidence,aiStructuredOutput:structured,referenceObservationVersion:parameters.referenceObservationVersion}).output : normalizeFrameAnalysisOutput(structured, {
        original: parameters.renderMode === 'ai-original', transcribeAudio: parameters.transcribeAudio === true,
        durationSeconds: Number(analysisEvidence?.durationSeconds),
      });
      result.outputReferences = { ...result.outputReferences, ...output, structured: output };
      if(parameters.analysisPipelineVersion===3) {
        const validated=validateReferenceEvidence({analysisEvidence,aiStructuredOutput:output,referenceObservationVersion:parameters.referenceObservationVersion});
        analysisEvidence={...validated.evidence,shotMatches:validated.output.shots,visualCoverage:output.visualCoverage};
        const quality=assessReferenceQuality(analysisEvidence);
        await saveQualityReport({workspaceId,taskId,stage:'reference',policyVersion:1,subject:{evidence:analysisEvidence,output},
          decision:quality.status==='passed'?'qualified':'insufficient',report:quality});
        await saveAnalysisProgress(taskId,workspaceId,{analysisEvidence,referenceQuality:quality});
        await query("UPDATE reference_analysis_runs r SET quality_status=$4 FROM generation_tasks t WHERE r.task_id=$1 AND r.workspace_id=$2 AND r.owner_token=$3 AND t.id=r.task_id AND t.execution_token=$3 AND t.status='running'",[taskId,workspaceId,generationExecutionToken(),quality.status==='passed'?'qualified':'insufficient']);
      }
    } catch (error) {
      if (!(error instanceof FrameAnalysisOutputError)&&parameters.workflowVersion!==2) throw error;
      const code=isRecordLike(error)&&typeof error.code==='string'?error.code:'REFERENCE_VALIDATION_FAILED';
      const message=error instanceof Error?error.message:'参考视频理解校验失败';
      await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, code, message, result.providerRequestId, {
        outputReferences: result.outputReferences ?? null, rawResponse: result.rawResponse ?? null,
        metadata: { ...result.metadata, analysisEvidence, analysisStage: 'matching', validationError: { code, message } },
      });
      await job.log('frame analysis validation failed: ' + code);
      return { taskId, workspaceId, action: 'failed', errorCode: code };
    }
    result.metadata = { ...result.metadata, analysisBasis: analysisEvidence ? 'video-frames' : 'metadata-only', analysisEvidence, referenceCoverage: analysisEvidence?.referenceCoverage };
    if (analysisEvidence) await saveGenerationProgress(taskId, workspaceId, referenceAnalysisProgress('saving', parameters.transcribeAudio === true));
  }

  const providerResult: ProviderResultShape = {
    outputReferences: result.outputReferences ?? null,
    metadata: { ...result.metadata, ...(originalResume ? { originalResume } : {}), ...(storyboardBinding && imageEvidence ? { productImageFingerprint: imageEvidence.fingerprint } : {}), transcriptRevision: original?.evidence.transcriptRevision ?? remix?.evidence.transcriptRevision ?? null },
    rawResponse: result.rawResponse ?? null,
  };
  if(isRecordLike(generationParameters.productFactPack))providerResult.metadata={...providerResult.metadata,productFactPack:generationParameters.productFactPack};
  if(original&&parameters.referenceQualityPolicyVersion!==undefined)providerResult.metadata={...providerResult.metadata,referenceQuality:assessReferenceQuality(original.evidence)};
  const providerResultJson = safeJsonStringify(providerResult);
  const costAmountNumber = result.costAmountNumber ?? null;
  const costCurrency = result.costCurrency ?? 'CNY';

  await saveGenerationStage(taskId, workspaceId, '校验生成内容与保存结果');
  // 先持久化产物，再标记任务成功；避免媒体渲染或落库失败时仍显示 succeeded。
  try {
    if (originalResume) {
      // Save the exact creative plan before any paid video submission. Manual retries
      // resume the same shot checkpoints instead of generating another batch of scripts.
      const saved = await query(
        `UPDATE generation_tasks SET provider_result=$3::jsonb, updated_at=now()
          WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$4::uuid RETURNING id`,
        [taskId, workspaceId, providerResultJson, generationExecutionToken()],
      );
      if (!saved?.rowCount) throw new Error('任务已停止，终止原创视频生成');
    }
    await withOutputDeliveryRetries(() => persistGenerationOutputs({
      taskId,
      workspaceId,
      provider,
      model,
      promptVersion,
      providerResult,
      providerRequestId: result.providerRequestId,
      costAmountNumber,
      costCurrency,
      upstreamAnalysis,
      remix,
      original,
    }), {
      maxRetries: original && ['product-video', 'batch-fission'].includes(jobType)
        ? Math.max(0, (task.maxRetries ?? outputDeliveryRetryPolicy.maxRetries) - (task.retryCount ?? 0)) : 0,
      onRetry: async (retry, error) => {
        const saved = await query(`UPDATE generation_tasks SET retry_count=retry_count+1,updated_at=now()
          WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3::uuid
            AND retry_count<max_retries RETURNING retry_count`, [taskId, workspaceId, generationExecutionToken()]);
        if (!saved?.rowCount) throw error;
        await query(`INSERT INTO generation_task_events(task_id,actor_type,action,from_status,to_status,details)
          VALUES($1,'system','retried','running','running',$2::jsonb)`, [taskId, JSON.stringify({
          reason: error instanceof VideoProviderError ? error.code : 'VIDEO_RECOVERY',
          retryCount: saved.rows[0].retry_count, maxRetries: task.maxRetries, automatic: true, resumeOnly: true })]);
        await saveGenerationStage(taskId, workspaceId, `视频恢复重试 ${retry}/${Math.min(task.maxRetries, outputDeliveryRetryPolicy.maxRetries)}：复用任务号与已完成镜头`);
        await job.log(`generation task ${taskId} resumed video delivery retry ${retry}`);
      },
    });
  } catch (error) {
    const invalidPlan = error instanceof OriginalPlanValidationError;
    const errorCode = invalidPlan ? 'AI_ORIGINAL_PLAN_INVALID' : error instanceof SpeechProviderError || error instanceof OriginalSpeechError || error instanceof ContentAdaptationError || error instanceof VideoProviderError || error instanceof VideoDurationError || error instanceof HttpError || error instanceof StorageOperationError || error instanceof OriginalAssemblyError || error instanceof OriginalAudioError || error instanceof OriginalNativeMediaError ? error.code : 'GENERATION_OUTPUT_PERSIST_FAILED';
    const errorMessage = error instanceof Error ? error.message : String(error);
    const videoAttempt = error instanceof VideoProviderError && error.configuration ? {
      ...error.configuration, failedAt: new Date().toISOString(), stage: error.stage, httpStatus: error.httpStatus,
      upstreamCode: error.upstreamCode, upstreamRequestId: error.upstreamRequestId, submissionRejected: error.submissionRejected,
      contentRejectionReason: error.contentRejectionReason,
    } : null;
    // Keep failed model output for diagnosis, but never reuse an invalid plan on retry.
    const diagnosticResult = original ? {
      ...providerResult,
      metadata: { ...providerResult.metadata, ...(invalidPlan ? { originalResume: null } : {}), videoAttempt, speechFailure:error instanceof SpeechProviderError?{code:error.code,stage:error.stage,retryable:error.retryable}:null, nativeFailure: error instanceof OriginalNativeMediaError ? {code:error.code,...error.details}:null },
    } : undefined;
    await markProviderFailure(taskId, workspaceId, provider, model, promptVersion, errorCode, errorMessage, result.providerRequestId, diagnosticResult);
    if(error instanceof OriginalNativeMediaError)await recordTaskFailure({source:'generation:native-media',taskId,workspaceId,error,
      details:{...error.details,automaticRetry:false}});
    if (videoAttempt || error instanceof OriginalNativeMediaError) await query(`INSERT INTO generation_task_events(task_id,actor_type,action,from_status,to_status,details)
      VALUES($1,'system','failed','running','failed',$2::jsonb)`, [taskId, JSON.stringify({ errorCode, videoAttempt,
        ...(error instanceof OriginalNativeMediaError?{nativeFailure:{code:error.code,...error.details},automaticRetry:false}:{}) })]);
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
            provider_result = CASE WHEN task_type='frame-analysis' AND parameters->>'workflowVersion'='2'
              THEN $7::jsonb || jsonb_build_object('metadata', COALESCE(provider_result->'metadata','{}'::jsonb) || COALESCE($7::jsonb->'metadata','{}'::jsonb))
              ELSE $7::jsonb END,
            cost_amount = $8,
            cost_currency = $9,
            updated_at = now()
      WHERE id::text = $1
        AND workspace_id::text = $2
        AND status IN ('running','succeeded') AND execution_token=$10::uuid
  RETURNING id`,
    [taskId, workspaceId, provider, model, promptVersion, result.providerRequestId ?? null, providerResultJson, costAmountNumber, costCurrency, generationExecutionToken()],
  );
  if (!completed?.rowCount) {
    await job.log(`generation task ${taskId} left running state before completion; skipping success update`);
    return { taskId, workspaceId, action: 'skipped', provider, model };
  }

  await job.updateProgress(100);
  await job.log(`generation task ${taskId} completed by ${provider}/${model}`);
  return { taskId, workspaceId, action: 'succeeded', provider, model };
  } finally { stopHeartbeat(); }
}

export async function persistGenerationOutputs(context: PersistContext): Promise<void> {
  const { taskId, workspaceId } = context;
  try {
    // A committed version is the publication receipt; never render/publish it again.
    if ((await query("SELECT 1 FROM generation_versions WHERE task_id=$1 AND workspace_id=$2 AND origin<>'manual-edit' LIMIT 1", [taskId, workspaceId]))?.rowCount) return;
    // Render before taking task-row locks so heartbeats and cancellation remain responsive.
    const rendered: Awaited<ReturnType<typeof renderSourceRemix>>[] = [];
    const remix = context.remix;
    const original=context.original;
    const originalRendered:OriginalRendered[]=[];
    const outputReports:Awaited<ReturnType<typeof reviewOutputCandidate>>[]=[];
    if(original){
      const row=(await query<GenerationTaskRow>('SELECT task_type AS "taskType",parameters,input_snapshot AS "inputSnapshot" FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[taskId,workspaceId]))?.rows[0];
      if(!row)throw new Error('原创任务不存在');
      const params=normalizeParameters(row.parameters),output=extractStructuredOutput(context.providerResult),count=['batch-fission','storyboard'].includes(row.taskType)?Number(params.count??1):1;
      if(!Number.isSafeInteger(count)||count<1)throw new Error('原创生成数量须为正整数');
      const variants=originalPlanValues(output);
      if(!Array.isArray(variants)||variants.length!==count)throw new OriginalPlanValidationError(`原创脚本数量与请求不一致，需要 ${count} 版完整分镜`);
      const transcript=isRecordLike(original.evidence.transcript)?String(original.evidence.transcript.text??''):'';
      const visuals=Array.isArray(original.evidence.shotMatches)?original.evidence.shotMatches.filter(isRecordLike).map(s=>String(s.visual??'')):[];
      const durationSeconds=params.durationSeconds === undefined ? undefined : validateOriginalDuration(params.durationSeconds);
      const plans=variants.map((v,index)=>{
        try { return row.taskType==='storyboard'&&params.draftFirstVersion===1?validateStoryboardDraft(v,original.brief):(params.draftFirstVersion===1?validateStoryboardExecution:validateOriginalPlan)(v,original.brief,transcript,visuals,durationSeconds,params.recreationOptions); }
        catch(error) {
          if(error instanceof OriginalPlanValidationError && count>1) throw new OriginalPlanValidationError(`第 ${index+1} 版：${error.message}`);
          throw error;
        }
      });
      if(params.draftFirstVersion!==1) {
        validateDistinctOriginalPlans(plans);
        for(const plan of plans) requireContentAdaptation(plan,params.adaptationPolicyVersion,trustedReferenceDuration(original.evidence.durationSeconds));
      }
      const config = row.taskType === 'storyboard' ? null : await videoConfig(workspaceId, params,taskId);
      if (!(row.taskType === 'storyboard' && params.workflowVersion === 2)) {
        const videoModel = config?.model ?? (await getEnterpriseCapabilityConfig(workspaceId,'video_generation'))?.model ?? '';
        const submitted = config ? (await query<{variant:number;shot:number}>(
          'SELECT variant_index AS variant,shot_index AS shot FROM fission_original_shots WHERE workspace_id=$1 AND task_id=$2 AND (provider_job_id IS NOT NULL OR asset_id IS NOT NULL)',
          [workspaceId,taskId]))?.rows ?? [] : [];
        assertVideoPlanDurations(plans, videoModel, new Set(submitted.map(row => row.variant + ':' + row.shot)));
      }
      if(config){
        if(params.videoGenerationPlan!==undefined)assertVideoGenerationPlan(params.videoGenerationPlan,plans,config.model);
        const outputQuality=params.outputQualityPolicyVersion===1
          ? await requireOutputReviewer(workspaceId,isRecordLike(row.inputSnapshot)?row.inputSnapshot.outputQualityPolicy:undefined,plans,()=>assertGenerationAccess(taskId,workspaceId)):undefined;
        const native=config.audioMode===ORIGINAL_NATIVE_AUDIO;
        const timingVersion=mediaTimingPolicyVersion(params.mediaTimingPolicyVersion);
        if(native)videoRequestSpec(config);
        const deliveryOptions=assertRecreationOptionBinding(params);
        const nativeDirections=native?plans.map(plan=>nativeAudioDirection(plan,deliveryOptions,config.executionPolicy)):undefined;
        // Legacy delivery keeps optional checks; new-policy speech requires an available verifier before paid video submission.
        let nativeChecks:Awaited<ReturnType<typeof speechConfig>>|undefined;
        if(native)try{nativeChecks=await speechConfig(workspaceId,'transcription');}
        catch(error){
          await assertGenerationAccess(taskId,workspaceId);
          if(!(error instanceof SpeechProviderError))throw error;
        }
        const transcription=deliveryOptions?.voiceover!==false?nativeChecks:undefined;
        if(outputQuality&&native&&deliveryOptions?.voiceover!==false&&!transcription)throw new HttpError(409,'OUTPUT_NATIVE_SPEECH_VERIFIER_REQUIRED','当前语音校验配置不可用，未提交付费视频生成');
        const textInspection=native&&usesSavedCaptionPolicy(config.executionPolicy)?nativeChecks:undefined;
        await saveGenerationStage(taskId,workspaceId,'全任务恢复预检：检查全部镜头后再开始生成');
        let recoveryStage='全任务恢复预检：校验已生成镜头';
        const recovery=await preflightOriginalShots({workspaceId,taskId,plans,brief:original.brief,config,nativeDirections,mediaTimingPolicyVersion:timingVersion,exactDuration:deliveryOptions?.timingMode==='strict',
          onProgress:async()=>{await saveGenerationStage(taskId,workspaceId,recoveryStage);},
          onStage:async stage=>{recoveryStage=stage;await saveGenerationStage(taskId,workspaceId,stage);}});
        await saveGenerationStage(taskId,workspaceId,`恢复预检通过：复用 ${recovery.reusableShots} 段，查询原任务 ${recovery.resumableShots} 段，新生成 ${recovery.newShots} 段`);
        await saveGenerationStage(taskId,workspaceId,'生成前存储检查：验证写入、读回与清理');
        await preflightOriginalStorage({workspaceId,taskId});
        const brand=deliveryOptions?await readRecreationBrand(workspaceId,deliveryOptions,params.brandFingerprint):undefined;
        const speech=native||deliveryOptions?.voiceover===false?undefined:'speech' in original?original.speech:await speechConfig(workspaceId,'speech');
        if(speech && params.adaptationPolicyVersion && params.speechFingerprint!==speechExecutionFingerprint(speech))throw new HttpError(409,'ORIGINAL_SPEECH_CONFIG_CHANGED','配音配置与确认制作时不一致，请重新确认脚本及费用；不会自动改用新音色');
        const speechCache=speech?await originalSpeechCache({workspaceId,taskId,cacheTaskId:typeof params.speechCacheTaskId==='string'?params.speechCacheTaskId:undefined,config:speech,language:deliveryOptions?.language??'zh-CN',
          onProgress:()=>saveGenerationStage(taskId,workspaceId,'全量配音预检：生成或校验缓存')}):undefined;
        if(speechCache)await preflightOriginalSpeech({plans,strict:Boolean(params.adaptationPolicyVersion),durationSeconds,
          load:shot=>speechCache.prepare(shot.voiceover,shot.durationSeconds),onStage:stage=>saveGenerationStage(taskId,workspaceId,stage)});
        await saveGenerationStage(taskId,workspaceId,native?'模型原生音频模式，准备音画联合生成':speechCache?'全部配音预检通过，准备视频生成':'无配音模式，准备视频生成');
        await saveGenerationStage(taskId,workspaceId,'准备商品参考图');
        const reference=await prepareProductReference(original.images[0].bytes,config.size);let totalBytes=0;
        const totalShots = plans.reduce((sum, plan) => sum + plan.shots.length, 0);
        let completedShots = 0;
        let completedSteps = 0;
        let completedVideos = 0;
        let currentPercent: number | undefined;
        for(const[index,plan]of plans.entries()){
          let currentStage = '准备镜头';
          const onProgress = async () => saveGenerationProgress(taskId, workspaceId, {
            kind: 'units', stage: `第 ${index+1}/${plans.length} 版 · ${currentStage} · 镜头 ${completedShots}/${totalShots}，成片合成 ${completedVideos}/${plans.length}`, completed: completedSteps, total: totalShots*3 + plans.length + 1, unit: '步', currentPercent,
          });
          const onStage = async (stage:string) => { currentStage=stage; await onProgress(); };
          const candidateBinding=outputQuality?outputCandidateBinding({plan,brief:original.brief,options:deliveryOptions,brand:params.brandFingerprint??null,
            video:videoExecutionFingerprint(config),speech:params.speechFingerprint??null,policy:outputQuality.policy,...(timingVersion>=2?{mediaTimingPolicyVersion:timingVersion}:{})}):undefined;
          const cachedCandidate=candidateBinding?await readOutputCandidate(workspaceId,taskId,index+1,candidateBinding):null;
          let media=cachedCandidate?.media??await renderOriginalScenes({shots:plan.shots,speech,mediaTimingPolicyVersion:timingVersion,nativeAudio:native?{model:config.model,executionPolicy:config.executionPolicy,exactDuration:deliveryOptions?.timingMode==='strict',
            inspectText:textInspection?((bytes,seconds)=>extractBurnedSubtitles(textInspection,bytes,0.5,seconds,{strict:true,timeoutMs:60_000})):undefined,
            transcribe:transcription?((bytes,seconds,context)=>context?verifyNativeSpeech(transcription,bytes,seconds,{workspaceId,taskId,recoveryVersion:params.nativeSpeechRecoveryVersion as number|undefined,...context}):transcribeSpeech(transcription,bytes,seconds)):undefined}:undefined,size:config.size,durationSeconds,onProgress,options:deliveryOptions,brand:brand?.bytes,
            strictSpeech:Boolean(params.adaptationPolicyVersion),preparedSpeech:speechCache?(shot=>speechCache.read(shot.voiceover,shot.durationSeconds)):undefined,
            onStage:async stage=>{currentPercent=undefined;await onStage(stage);},
            onStepCompleted:async()=>{completedSteps++;currentPercent=undefined;await onProgress();},generate:async(shot,shotIndex)=>{
            currentPercent = undefined; await onProgress();
            const currentConfig = await videoConfig(workspaceId, params,taskId);
            if(speech && params.adaptationPolicyVersion && params.speechFingerprint!==speechExecutionFingerprint(await speechConfig(workspaceId,'speech')))throw new HttpError(409,'ORIGINAL_SPEECH_CONFIG_CHANGED','配音配置在制作期间变化，已停止新视频提交，请重新确认');
            if (videoExecutionFingerprint(currentConfig) !== videoExecutionFingerprint(config)) {
              throw new HttpError(409, 'VIDEO_RESUME_CONFIG_CHANGED', '视频执行配置在任务运行期间变更，已停止提交；请重新确认后重试');
            }
            const clip=await originalShot({workspaceId,taskId,variantIndex:index+1,shot,brief:original.brief,reference,config:{...config,nativeAudio:nativeDirections?.[index]},mediaTimingPolicyVersion:timingVersion,onProgress,
              beforeFreshSubmission:outputQuality?async()=>{await requireOutputReviewer(workspaceId,outputQuality.policy,plans,()=>assertGenerationAccess(taskId,workspaceId));}:undefined,
              onStage:async stage=>onStage(`镜头 ${shotIndex+1}/${plan.shots.length}：${stage}`),
              onProviderProgress: async value => { currentPercent = value ?? undefined; await onProgress(); }});
            completedShots++; completedSteps++; currentPercent = undefined; await onProgress(); return clip;
          }}).catch(error=>{if(error instanceof OriginalNativeMediaError)error.details.variantIndex=index+1;throw error;});
          if(outputQuality&&candidateBinding) {
            if(!cachedCandidate&&outputQuality.policy.outputRecoveryPolicy?.maxLocalAudioRepairs===1&&deliveryOptions?.voiceover!==false)
              media=await prepareOutputLocalAudio({workspaceId,taskId,variantIndex:index+1,binding:candidateBinding,media,onProgress});
            const candidate=cachedCandidate??await storeOutputCandidate(workspaceId,taskId,index+1,candidateBinding,media);
            media=candidate.media;
            outputReports.push(await reviewOutputCandidate({workspaceId,taskId,candidateId:candidate.candidate.id,binding:candidateBinding,media,
              reviewer:outputQuality.reviewer,brief:original.brief,images:original.images,voiceExpected:deliveryOptions?.voiceover!==false,onProgress,onStage}));
          }
          completedVideos++; completedSteps++; await onProgress();
          totalBytes+=media.buffer.length;if(totalBytes>300*1024*1024)throw new Error('批量成片超过300MB，请减少版本');originalRendered.push(media);
        }
      }
    }
    if (remix) {
      const row = (await query<GenerationTaskRow>('SELECT task_type AS "taskType",parameters FROM generation_tasks WHERE id=$1 AND workspace_id=$2', [taskId, workspaceId]))?.rows[0];
      if (!row) throw new Error('生成任务不存在');
      const params = normalizeParameters(row.parameters);
      const output = extractStructuredOutput(context.providerResult);
      const count = typeof params.count === 'number' ? Math.min(20, Math.max(1, Math.floor(params.count))) : 1;
      const variants = row.taskType === 'batch-fission' ? output?.variants : [output];
      if (!Array.isArray(variants) || variants.length !== (row.taskType === 'batch-fission' ? count : 1)) throw new Error('模型返回的脚本版本数量不符，请重新生成；不会用模板补齐');
      const plans = variants.map(variant => {
        if (!isRecordLike(variant)) throw new Error('模型未返回有效的剪辑脚本');
        return validateRemixShots(variant.shots, Number(remix.evidence.durationSeconds));
      });
      if (new Set(plans.map(plan => JSON.stringify(plan))).size !== plans.length) throw new Error('模型返回重复脚本，请重新生成不同版本');
      if (row.taskType !== 'storyboard') {
        let totalBytes = 0;
        const totalShots = plans.reduce((sum, shots) => sum + shots.length, 0);
        let finishedShots = 0;
        for (const [index, shots] of plans.entries()) {
          const media = await renderSourceRemix({ source: remix.source.bytes, shots, speech: remix.speech, durationSeconds: params.durationSeconds === 5 ? 5 : undefined, onProgress: async (completed, total) => {
            await saveGenerationProgress(taskId, workspaceId, { kind: 'units', stage: '已处理剪辑镜头', completed: finishedShots + completed, total: totalShots, unit: '个' });
          } });
          totalBytes += media.buffer.length;
          if (totalBytes > 300 * 1024 * 1024) throw new Error('批量成片超过 300MB，请减少版本数量');
          rendered.push(media);
          finishedShots += shots.length;
        }
      }
    }
    await saveGenerationStage(taskId, workspaceId, '保存生成结果与素材文件');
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
                output_asset_id AS "outputAssetId", input_snapshot AS "inputSnapshot"
           FROM generation_tasks
          WHERE id::text = $1
            AND workspace_id::text = $2
            AND status IN ('running','succeeded')
            AND ($3::uuid IS NULL OR execution_token=$3)
          FOR UPDATE`,
        [taskId, workspaceId, generationExecutionToken()],
      );
      const task = found.rows[0];
      if (!task) {
        throw new Error(
          'generation task ' + taskId + ' is not in running/succeeded state; refusing to persist outputs',
        );
      }
      const parameters = normalizeParameters(task.parameters);
      if ((await client.query("SELECT 1 FROM generation_versions WHERE task_id=$1 AND workspace_id=$2 AND origin<>'manual-edit' LIMIT 1", [taskId, workspaceId])).rowCount) return;
      const recreationSessionId = optionalString(parameters.recreationSessionId);
      if (remix || (original && !task.inputSnapshot)) {
        const boundSource=(remix??original)!.source;
        const stillAvailable = await client.query(`SELECT v.id FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
          WHERE v.id=$1 AND v.workspace_id=$2 AND v.asset_id=$3
          AND v.metadata->>'archivedAt' IS NULL
          AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0 FOR SHARE OF v,a`, [boundSource.videoId, workspaceId, boundSource.assetId]);
        if (!stillAvailable.rowCount) throw new Error('原素材已归档或不可用，停止保存成片');
      }

      // Keep request references immutable for idempotent submission; save decoded source provenance in versions.
      const evidence = context.providerResult.metadata?.analysisEvidence;
      if (task.taskType === 'frame-analysis' && isRecordLike(evidence)) {
        task.inputAssetId = optionalString(evidence.inputAssetId) ?? task.inputAssetId;
        task.videoId = optionalString(evidence.videoId) ?? task.videoId;
      }
      if (remix) { task.inputAssetId = remix.source.assetId; task.videoId = remix.source.videoId; }
      if(original){task.inputAssetId=original.source.assetId;task.videoId=original.source.videoId;
        if(!task.inputSnapshot) {
          const briefRow=recreationSessionId
          ? (await client.query<{revision:string}>(`SELECT revision::text AS revision FROM recreation_sessions WHERE id=$1 AND workspace_id=$2 FOR SHARE`,[recreationSessionId,workspaceId])).rows[0]
          : await taskProductBrief(workspaceId,taskId,client);
          if(briefRow?.revision!==original.brief.revision)throw new Error(recreationSessionId?'生成中复刻资料已变化，请重新生成分镜':'生成中商品资料已变化，请重新生成分镜');
        }
        const imageRows=await client.query(`SELECT id FROM assets WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND status='ready' AND deleted_at IS NULL FOR SHARE`,[workspaceId,original.brief.imageAssetIds]);if(imageRows.rowCount!==original.brief.imageAssetIds.length)throw new Error(recreationSessionId?'复刻参考图已不可用，停止保存':'商品参考图已不可用，停止保存');
      }

      const kind = task.taskType;
      const structured = extractStructuredOutput(context.providerResult);
      let productId = task.productId;
      if (!recreationSessionId && !productId && task.videoId) {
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
      const needsMedia = kind === 'batch-fission' || kind === 'product-video';
      if (needsMedia && !storageReady) throw new Error('STORAGE_CREDENTIALS_NOT_CONFIGURED: 视频生成需要配置对象存储');
      const storageBucket = needsMedia ? await storage.ensureBucket() : storage.defaultBucket;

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

      /** Only persist ready assets after rendering and storage both succeed. */
      const publishMedia = async (input: {
        assetType: 'image' | 'video';
        objectKey: string;
        metadata: Record<string, unknown>;
        render: () => Promise<{ buffer: Buffer; mimeType: string; byteSize: number; width: number; height: number; durationSeconds: number; poster?: Buffer }>;
      }): Promise<{ assetId: string; rendered: boolean; durationSeconds: number }> => {
        try {
          const media = await input.render();
          if(input.assetType==='video'){
            const checked=await inspectVideoFile(media.buffer,{requireCompatible:true});
            if(media.byteSize!==checked.byteSize)throw new Error('GENERATION_VIDEO_SIZE_MISMATCH');
            Object.assign(input.metadata,{artifactRole:'final',mediaValidation:{version:1,status:'passed',
              checksum:checked.checksum,byteSize:checked.byteSize,width:checked.width,height:checked.height,
              durationSeconds:checked.durationSeconds,checkedAt:new Date().toISOString()}});
          }
          if (input.assetType === 'video' && parameters.durationSeconds === 5 && Math.abs(media.durationSeconds - 5) > 0.15) {
            throw new Error('成片时长与所选 5 秒不一致');
          }
          {
            await storage.putObject({ objectKey: input.objectKey, body: media.buffer, mimeType: media.mimeType, bucket: storageBucket, cacheControl: 'public, max-age=31536000, immutable' });
            const receipt=await storage.inspectObject(storageBucket,input.objectKey);
            if(receipt?.byteSize!==media.buffer.length)throw new Error('GENERATION_MEDIA_WRITE_INCOMPLETE');
          }
          const assetId = await insertAsset('generated', input.assetType, input.objectKey, input.metadata, media);
          if(input.assetType==='video'){
            await recordVideoFingerprint(client,workspaceId,assetId,media.buffer);
            await client.query('SAVEPOINT generation_video_poster');
            try{
              const frame=media.poster?{buffer:media.poster,mimeType:'image/png'}:await extractVideoPoster(media.buffer);
              const posterKey=input.objectKey+(media.poster?'.poster.png':'.poster.jpg');
              const published=await storage.putObject({bucket:storageBucket,objectKey:posterKey,body:frame.buffer,mimeType:frame.mimeType});
              const receipt=await storage.inspectObject(published.bucket,published.objectKey);
              if(receipt?.byteSize!==frame.buffer.length)throw new Error('GENERATION_POSTER_WRITE_INCOMPLETE');
              input.metadata.posterObjectKey=posterKey;
              await client.query('UPDATE assets SET metadata=$3::jsonb WHERE workspace_id=$1 AND id=$2',[workspaceId,assetId,JSON.stringify(input.metadata)]);
              await client.query(`INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,source_asset_id,metadata)
                VALUES($1,$2,$3,$4,'thumbnail',$5,$6,'ready',$7,'{"kind":"generation-poster"}'::jsonb)`,
              [workspaceId,storage.storageProvider,published.bucket,published.objectKey,frame.mimeType,frame.buffer.length,assetId]);
              await client.query('RELEASE SAVEPOINT generation_video_poster');
            }catch(error){
              await client.query('ROLLBACK TO SAVEPOINT generation_video_poster');
              await client.query('RELEASE SAVEPOINT generation_video_poster');
              console.warn('[generation] poster deferred; completed video retained',assetId,error);
            }
          }
          return { assetId, rendered: true, durationSeconds: media.durationSeconds };
        } catch (error) {
          console.error('[generation] media render/upload failed', input.objectKey, error);
          throw error;
        }
      };

      if (original && (kind === 'batch-fission' || kind === 'product-video')) {
        const variants=kind==='batch-fission'?structured!.variants as Record<string,unknown>[]:[structured!];
        for(const[index,media]of originalRendered.entries()){
          const variant=variants[index];
          const metadata={source:kind,generationTaskId:taskId,variantIndex:index+1,provider:context.provider,model:context.model,renderMode:'ai-original',mediaRendered:true,aiGenerated:true,sourceVideoId:original.source.videoId,referenceVideoUsedFor:'method-analysis-only',sourceFootageReused:false,analysisTaskId:parameters.analysisTaskId,storyboardTaskId:parameters.storyboardTaskId,recreationSessionId:recreationSessionId??undefined,productBrief:original.brief,creativeMethod:original.method,creativeConcept:variant.creativeConcept,adaptationNotes:variant.adaptationNotes,timeline:media.timeline,shots:media.timeline,...(media.mediaDuration?{mediaDuration:media.mediaDuration}:{}),subtitleTiming:media.subtitleTiming,syntheticVoice:true,audioSource:media.audioSource??'tts',nativeScriptValidation:media.nativeScriptValidation,nativeCheckWarnings:media.timeline.flatMap(shot=>shot.nativeWarnings??[]),visualValidation:'not-assessed',storyboardProvenance:parameters.storyboardProvenance,executionPolicy:parameters.executionPolicy,voice:media.voice,speechModel:media.speechModel,spokenScript:media.timeline.map(s=>s.voiceover).join(' '),publishCopy:variant.publishCopy,renderedBy:media.audioSource==='model-native'?'ai-video+native-audio+ffmpeg+asr':'ai-video+tts+ffmpeg+ass'};
          Object.assign(metadata,{transitionMode:parameters.transitionMode??'cut',continuity:'not-assessed'});
          Object.assign(metadata,{syntheticVoice:parameters.recreationOptions ? assertRecreationOptionBinding(parameters)!.voiceover : true,
            ...(parameters.recreationOptions ? { recreationOptions:parameters.recreationOptions,brandFingerprint:parameters.brandFingerprint,
              outputSize:media.width+'x'+media.height,outputCanvas:'local-fit-and-pad',
              soundEffects:assertRecreationOptionBinding(parameters)!.soundEffects?(media.audioSource==='model-native'?'model-native':'local-transition-v1'):'none',
              spokenScript:assertRecreationOptionBinding(parameters)!.voiceover?media.timeline.map(s=>s.voiceover).join(' '):'',
              captionScript:media.timeline.map(s=>s.subtitle||s.voiceover).join(' '),
              renderedBy:media.audioSource==='model-native'?'ai-video+native-audio+ffmpeg+asr':assertRecreationOptionBinding(parameters)!.voiceover?'ai-video+tts+ffmpeg+ass':'ai-video+ffmpeg+ass' } : {})});
          const verifiedMetadata={...metadata,assemblyIntegrity:media.assemblyIntegrity,audioIntegrity:media.audioIntegrity};
          if(parameters.outputQualityPolicyVersion===1) {
            const report=outputReports[index];
            if(!report||!['qualified','qualified-with-warnings'].includes(report.decision))throw new HttpError(409,'OUTPUT_QUALITY_RECEIPT_REQUIRED');
            Object.assign(verifiedMetadata,{outputQualityPolicyVersion:1,outputQuality:report,visualValidation:report.decision});
          }
          const objectKey=buildObjectKey({kind:kind as 'batch-fission'|'product-video',taskId,sequence:index+1,extension:'mp4'});
          const published=await publishMedia({assetType:'video',objectKey,metadata:verifiedMetadata,render:async()=>media});outputAssetIds.push(published.assetId);
          if(parameters.outputQualityPolicyVersion===1) {
            const report=outputReports[index];
            const linked=await client.query("UPDATE generation_output_candidates SET published_asset_id=$4,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND task_id=$3 AND media_sha256=$5 AND binding=$6 AND decision IN ('qualified','qualified-with-warnings') AND (published_asset_id IS NULL OR published_asset_id=$4) RETURNING id",
              [report.candidateId,workspaceId,taskId,published.assetId,report.mediaSha256,report.binding]);
            if(!linked.rowCount)throw new HttpError(409,'OUTPUT_QUALITY_RECEIPT_REQUIRED');
          }
          await client.query(`INSERT INTO video_materials(workspace_id,product_id,asset_id,title,duration_seconds,review_status,metadata) VALUES($1,$2,$3,$4,$5,'approved',$6::jsonb)`,[workspaceId,productId,published.assetId,(optionalString(variant.title)??`AI原创改编 ${index+1}`).slice(0,255),Math.max(1,Math.round(media.durationSeconds)),JSON.stringify(verifiedMetadata)]);
        }
        if (!recreationSessionId) await completeWorkflowStepForRef(client,{workspaceId,stepType:'fission',productId,videoId:task.videoId,outputRefs:{generationTaskId:taskId,materialCount:outputAssetIds.length}});
      } else if (remix && (kind === 'batch-fission' || kind === 'product-video')) {
        const variants = kind === 'batch-fission' ? structured!.variants as Record<string, unknown>[] : [structured!];
        for (const [index, media] of rendered.entries()) {
          const variant = variants[index];
          const metadata = {
            source: kind, generationTaskId: taskId, variantIndex: index + 1, provider: context.provider, model: context.model,
            renderMode: 'source-remix', mediaRendered: true, aiGenerated: true, sourceVideoId: remix.source.videoId,
            sourceAssetId: remix.source.assetId, analysisTaskId: parameters.analysisTaskId, storyboardTaskId: parameters.storyboardTaskId,
            timeline: media.timeline, subtitleTiming: media.subtitleTiming, syntheticVoice: true, voice: media.voice,
            speechModel: media.speechModel, scriptHooks: variant.scriptHooks, spokenScript: media.timeline.map(s => s.voiceover).join(' '),
            publishCopy: variant.publishCopy, shots: media.timeline, renderedBy: 'ffmpeg+source+tts+ass',
          };
          const objectKey = buildObjectKey({ kind: kind as 'batch-fission' | 'product-video', taskId, sequence: index + 1, extension: 'mp4' });
          const published = await publishMedia({ assetType: 'video', objectKey, metadata, render: async () => media });
          outputAssetIds.push(published.assetId);
          await client.query(`INSERT INTO video_materials(workspace_id,product_id,asset_id,title,duration_seconds,review_status,metadata)
            VALUES($1,$2,$3,$4,$5,'approved',$6::jsonb)`, [workspaceId, productId, published.assetId,
            (optionalString(variant.title) ?? `原素材裂变 ${index + 1}`).slice(0,255), Math.max(1, Math.round(media.durationSeconds)), JSON.stringify(metadata)]);
        }
        if (kind === 'batch-fission' && !recreationSessionId) await completeWorkflowStepForRef(client, { workspaceId, stepType: 'fission', productId, videoId: task.videoId,
          outputRefs: { generationTaskId: taskId, materialCount: outputAssetIds.length } });
      } else if (kind === 'batch-fission') {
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
                source: 'batch-fission', recreationSessionId: recreationSessionId ?? undefined,
                generationTaskId: taskId,
                provider: context.provider,
                model: context.model,
                sequence,
                renderedBy: assetType === 'video' ? 'ffmpeg+sharp' : 'sharp',
              }),
              sequence,
            },
            render: () => assetType === 'video'
              ? renderProductVideo({ scenes: [scene], options: { seconds: parameters.durationSeconds === 5 ? 5 : 12, width: 720, height: 1280 }, exactDuration: parameters.durationSeconds === 5 })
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
               ($1, $2, $3, $4, $5, 'approved', $6::jsonb)`,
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

        if (!recreationSessionId) await completeWorkflowStepForRef(client, {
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
        const seconds = parameters.durationSeconds === 5 ? 5 : content.durationSeconds ?? Math.min(45, Math.max(10, scenes.length * 8));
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
          render: () => renderProductVideo({ scenes, options: { seconds, width: 720, height: 1280 }, exactDuration: parameters.durationSeconds === 5 }),
        });
        const assetId = published.assetId;
        outputAssetIds.push(assetId);

        await client.query(
          `INSERT INTO video_materials
             (workspace_id, product_id, asset_id, title, duration_seconds, review_status, metadata)
             VALUES
               ($1, $2, $3, $4, $5, 'approved', $6::jsonb)`,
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
        ...(original?{productBrief:original.brief,creativeMethod:original.method,sourceFootageReused:false,analysisTaskId:original.analysisTaskId}:{}),
        ...(context.providerResult.metadata?.productFactPack?{productFactPack:context.providerResult.metadata.productFactPack}:{}),
        transcriptRevision: context.providerResult.metadata?.transcriptRevision ?? null,
        // 记录本次生成实际注入的上游人工微调分析，便于版本回溯与审计。
        ...(context.upstreamAnalysis ? { upstreamAnalysis: context.upstreamAnalysis } : {}),
        sourceContext: {
          productId: task.productId,
          recreationSessionId: recreationSessionId ?? null,
          videoId: task.videoId,
          inputAssetId: original?.source.assetId ?? remix?.source.assetId ?? task.inputAssetId,
        },
        aiStructuredOutput: structured,
        ...(kind==='storyboard'&&parameters.workflowVersion===2?{...(parameters.draftFirstVersion===1?{draftFirstVersion:1}: {factAuditVersion}),productImageFingerprint:context.providerResult.metadata?.productImageFingerprint}:{}),
        ...(context.providerResult.metadata?.analysisEvidence ? { analysisEvidence: context.providerResult.metadata.analysisEvidence } : {}),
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

      if (kind === 'batch-fission' || kind === 'product-video') {
        await archiveGenerationOrDefer(client, workspaceId, taskId);
      }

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
            recreationSessionId: recreationSessionId ?? null,
            videoId: task.videoId ?? null,
            variantCount: outputAssetIds.length,
            assetIds: outputAssetIds,
            provider: context.provider,
            model: context.model,
          },
        });
      }
      // Publish outputs and the terminal state atomically, including billing settlement.
      if (original && (kind === 'batch-fission' || kind === 'product-video')) {
        await client.query(
          `UPDATE generation_tasks SET status='succeeded',progress=100,error_code=NULL,error_message=NULL,
            provider=$3,model=$4,prompt_version=$5,provider_request_id=$6,provider_result=$7::jsonb,
            cost_amount=$8,cost_currency=$9,updated_at=now() WHERE id=$1 AND workspace_id=$2`,
          [taskId, workspaceId, context.provider, context.model, context.promptVersion,
            context.providerRequestId ?? null, safeJsonStringify(context.providerResult), context.costAmountNumber, context.costCurrency]);
      }
    });
  } catch (error) {
    console.error('[generation] failed to persist generation outputs', context.taskId, error);
    throw error;
  }
}
import { prepareOutputLocalAudio } from '../modules/output-local-audio-repair.js';
