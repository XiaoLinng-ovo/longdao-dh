import { mediaTimingPolicyVersion, reportedMediaSeconds, MEDIA_SHOT_TOLERANCE_SECONDS, type MediaTimingPolicyVersion } from '../original-media-timing-policy.js';
import { safeVideoRejectionReason, isVideoContentRejection } from '../video-rejection.js';
import { randomUUID } from 'node:crypto';
import { assertFissionVideoRequest } from '../../modules/fission-video-spend-dispatch.js';
import type { VideoSettings } from '../../modules/fission-original.js';
import { exactVideoClipSeconds } from './video-duration.js';
import { MAX_DECODED_VIDEO_CLIP_SECONDS } from './seedance-capabilities.js';
import { assertVideoFrameConstraints, type VideoFrameConstraints } from './video-capabilities.js';
import { isRejectedVideoSubmission } from './video-submission.js';
import { validateSeedanceReference, videoRequestSpec } from './video-request.js';
import type { AiSourceIdentity } from './platform-config.js';
import { videoQuoteEvidence, type VideoQuoteEvidence } from './video-quote-evidence.js';

export type VideoConfig = VideoSettings & { baseUrl: string; apiKey: string; identity?: AiSourceIdentity; beforeRequest?: (stage?: Stage) => Promise<void> };
export type VideoJob = { id: string; status: string; progress?: number; seconds?: string | number;
  error?: { code?: string; message: string; upstreamRequestId?: string; contentRejectionReason?: string } };
export type VideoDurationEvidence = { version: 2; requestedSeconds: number; reportedMinSeconds: number | null;
  reportedMaxSeconds: number | null; metadataMissing: boolean; metadataInvalid: boolean };
type Stage = 'quote' | 'submit' | 'poll' | 'download';
const stageNames: Record<Stage, string> = { quote: '获取视频网关报价', submit: '提交视频镜头', poll: '查询视频生成进度', download: '下载已生成视频' };
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class VideoProviderError extends Error {
  submissionRejected = false;
  contentRejectionReason?: string;
  configuration?: { model: string; sourceConfigId: string | null; sourceName: string | null; sourceRevision: number | null; configUpdatedAt: Date | null;
    size: string; seconds: number; resolution?: string; ratio?: string; operation?: string; variantIndex?: number; shotIndex?: number; attemptId?: string };
  constructor(public code: string, message: string, public stage: Stage, public httpStatus?: number,
    public upstreamCode?: string, public upstreamRequestId?: string) {
    super(message);
    this.name = 'VideoProviderError';
  }
}

// Upstreams can echo credentials, URLs and prompts. Persist only known error categories and opaque request IDs.
const knownUpstreamCodes = new Set(['model_not_found', 'invalid_model', 'invalid_api_key', 'permission_denied', 'insufficient_quota', 'rate_limit_exceeded', 'invalid_request_error', 'content_policy_violation', 'unsupported_model', 'authentication_error', 'authorization_error', 'unsupported_spec', 'video_pricing_changed']);
const safeUpstreamReasons: Record<string, string> = {
  'resolution is required': '上游要求提供分辨率 resolution',
  'Decode video pricing request (maximum 4096 bytes): json: unknown field "generate_audio"': '报价接口不支持 generate_audio 字段，需要修复接口适配',
  'size conflicts with resolution': '上游判定尺寸 size 与分辨率 resolution 不匹配',
  'Invalid ratio': '上游不支持当前画面比例 ratio',
  'seconds or duration must be a positive integer': '上游要求视频时长为正整数',
  'X-Video-Operation must be text-to-video or image-to-video': '上游要求指定文生视频或图生视频操作类型',
  'Video pricing or request parameters changed; obtain a new quote before submitting': '上游要求与当前参数匹配的有效报价，报价可能已过期或网关价格已调整；仅在确认未派发时允许重新获取报价后重试',
};
async function readErrorDetails(response: Response, apiKey: string) {
  const rawId = response.headers.get('x-request-id') ?? response.headers.get('request-id');
  const requestId = rawId && /^[a-zA-Z0-9_:-]{6,128}$/.test(rawId) && !/^sk[-_]/i.test(rawId) && !rawId.includes(apiKey) ? rawId : undefined;
  let code: string | undefined;
  let reason: string | undefined;
  try {
    const body = JSON.parse((await boundedBody(response, 8 * 1024)).toString('utf8'));
    const value = body?.error?.code ?? body?.code ?? body?.error?.type ?? body?.type;
    if (typeof value === 'string' && (knownUpstreamCodes.has(value) || isVideoContentRejection(value)) && !value.includes(apiKey)) code = value;
    const message = body?.error?.message ?? body?.message;
    if (typeof message === 'string' && Object.hasOwn(safeUpstreamReasons, message)) reason = safeUpstreamReasons[message];
    reason ??= safeVideoRejectionReason(code, message, apiKey);
  } catch { /* Diagnostics must not change the known HTTP submission outcome. */ }
  return { code, requestId, reason, dispatch: response.headers.get('x-video-dispatch') === 'rejected' ? 'rejected' : undefined };
}

async function boundedBody(response: Response, max: number) {
  if (!response.body) throw new Error('视频接口返回空内容');
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > max) throw new Error('视频接口响应超过大小限制');
      chunks.push(item.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return Buffer.concat(chunks);
}

function endpoint(config: VideoConfig, path: string, stage: Stage) {
  const base = config.baseUrl.trim().replace(/\/+$/, '');
  return base + (base.endsWith('/v1') ? '' : '/v1') + (stage === 'quote' ? '/sub2api/videos/pricing' : '/videos' + path);
}

type RequestOptions = {
  stage: Stage; deadline: number; body?: FormData | string; retryDelayMs: number; requestTimeoutMs: number;
  operation?: string; pricingVersion?: string; idempotencyKey?: string;
  beforeSubmit?: () => void | Promise<void>;
  onProgress?: () => Promise<void>;
};

function timeoutError(stage: Stage) {
  if (stage === 'quote') return new VideoProviderError('VIDEO_PRICING_TIMEOUT', '获取视频网关报价超时；尚未提交视频生成，可重新获取报价后重试', stage);
  return new VideoProviderError('VIDEO_GENERATION_TIMEOUT',
    '镜头生成或下载超时，已保存的镜头和服务端任务号会保留，可在任务中心重试继续处理', stage);
}

function transientStatus(status: number) {
  return [408, 429, 500, 502, 503, 504].includes(status);
}

function quoteFailureHint(status: number) {
  const prefix = '；尚未提交视频生成，不会产生生成任务；';
  if (status === 400) return prefix + '报价请求被拒绝，请核对模型与参数或联系管理员；重复获取相同报价无法解决参数错误';
  if (status === 401 || status === 403) return prefix + '请联系企业管理员检查密钥或接口权限，修正后重试';
  if (status === 429) return prefix + '报价接口限流，请稍后重试';
  if (transientStatus(status)) return prefix + '报价服务暂时不可用，请稍后重试';
  return prefix + '请核对接口地址、模型和参数，修正后重试';
}

async function request<T>(config: VideoConfig, path: string, options: RequestOptions, read: (response: Response) => Promise<T>): Promise<T> {
  // Generation POSTs never retry. Quotes are non-generating, but fail promptly for explicit retry.
  const maxRetries = options.body ? 0 : 3;
  for (let attempt = 0; ; attempt++) {
    await options.onProgress?.();
    await config.beforeRequest?.(options.stage);
    if(options.stage==='quote'||options.stage==='submit')await assertFissionVideoRequest(config,options.stage,options.idempotencyKey);
    const remaining = options.deadline - Date.now();
    if (remaining <= 0) throw timeoutError(options.stage);
    if (options.stage === 'submit') await options.beforeSubmit?.();
    if (options.stage === 'submit') await assertFissionVideoRequest(config,'submit',options.idempotencyKey,true);
    let failure: VideoProviderError;
    try {
      const response = await fetch(endpoint(config, path, options.stage), {
        method: options.body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + config.apiKey,
          ...(typeof options.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
          ...(options.body && options.operation ? { 'X-Video-Operation': options.operation } : {}),
          ...(options.pricingVersion ? { 'X-Video-Pricing-Version': options.pricingVersion } : {}),
          ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}) },
        ...(options.body ? { body: options.body } : {}),
        signal: AbortSignal.timeout(Math.max(1, Math.min(options.requestTimeoutMs, remaining))), redirect: 'error',
      });
      if (response.ok) return await read(response);
      const details = await readErrorDetails(response, config.apiKey);
      const rejected = isRejectedVideoSubmission(options.stage, response.status, details);
      failure = new VideoProviderError(options.stage === 'quote' && response.status === 400 ? 'VIDEO_PRICING_REQUEST_INVALID' : 'VIDEO_PROVIDER_HTTP_ERROR',
        stageNames[options.stage] + '接口返回 HTTP ' + response.status +
        (options.stage === 'quote' ? quoteFailureHint(response.status) : options.body instanceof FormData ? '，请求时长为 ' + options.body.get('seconds') + ' 秒；' +
          (rejected ? '请求被拒绝，请核对视频模型、接口权限及参数后重试。不会自动改用更长档位' : '提交结果尚不明确，为避免重复付费，请先核对服务商任务后再重试') : '；已提交任务号和已完成镜头会保留，可重试继续处理') +
        (details.reason ? '；原因：' + details.reason : '') + (details.requestId ? '；上游请求 ID：' + details.requestId : ''),
        options.stage, response.status, details.code, details.requestId);
      failure.submissionRejected = rejected;
      if (options.stage === 'submit' && response.status >= 400 && response.status < 500)
        failure.contentRejectionReason = safeVideoRejectionReason(details.code, details.reason, config.apiKey);
      if (!transientStatus(response.status)) throw failure;
    } catch (error) {
      if (error instanceof VideoProviderError) throw error;
      // Payload validation failures are not network outages and must fail immediately.
      if (!(error instanceof TypeError) && !(error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name))) throw error;
      failure = new VideoProviderError(options.stage === 'submit' ? 'VIDEO_SUBMISSION_UNCERTAIN' : 'VIDEO_PROVIDER_CONNECTION_FAILED',
        options.stage === 'submit' ? '视频镜头提交连接失败或超时，提交结果尚不明确；为避免重复付费不会自动再次提交，请先核对服务商任务' : options.stage === 'quote' ? '获取视频网关报价连接失败或超时；尚未提交视频生成，可重试' :
          stageNames[options.stage] + '连接失败或超时；已提交的镜头任务和已完成镜头会保留，可重试继续处理', options.stage);
    }
    if (attempt >= maxRetries) throw failure;
    const remainingAfterRequest = options.deadline - Date.now();
    if (remainingAfterRequest <= 0) throw timeoutError(options.stage);
    await sleep(Math.min(options.retryDelayMs * 2 ** attempt, remainingAfterRequest));
  }
}

async function job(response: Response, apiKey = ''): Promise<VideoJob> {
  // Read failures stay distinguishable from malformed JSON so interrupted bodies can be retried.
  const bytes = await boundedBody(response, 128 * 1024);
  let value: VideoJob;
  try { value = JSON.parse(bytes.toString()); } catch { throw new Error('视频接口未返回有效任务JSON'); }
  if (!value || typeof value.id !== 'string' || !value.id || value.id.length > 300 ||
      !['queued', 'in_progress', 'completed', 'failed', 'cancelled'].includes(value.status)) {
    throw new Error('视频接口返回不兼容的任务状态，须使用标准异步 Videos 接口');
  }
  const raw = value as VideoJob & { error?: { code?: string; message: string; upstream_request_id?: string } };
  const message = raw.error?.message;
  const reason = typeof message !== 'string' ? undefined
    : /api key status is not active/i.test(message) ? '上游执行凭证未激活，请联系算力平台核对执行通道'
    : /copyright restrictions/i.test(message) ? '上游输出版权审核未通过'
    : /content.*(moderation|policy)/i.test(message) ? '上游内容审核未通过' : undefined;
  const code = raw.error?.code;
  const contentRejectionReason = safeVideoRejectionReason(code, message, apiKey);
  const requestId = raw.error?.upstream_request_id;
  const safeId = typeof requestId === 'string' && /^[a-zA-Z0-9_:-]{6,128}$/.test(requestId)
    && !/^sk[-_]/i.test(requestId) && (!apiKey || !requestId.includes(apiKey)) ? requestId : undefined;
  return { id: value.id, status: value.status, progress: value.progress, seconds: value.seconds,
    ...(raw.error ? { error: { code: (['InternalError',...knownUpstreamCodes].includes(code ?? '') || isVideoContentRejection(code)) ? code : undefined,
      message: contentRejectionReason ?? reason ?? '上游视频任务执行失败，请使用任务号核查算力平台记录', upstreamRequestId: safeId, contentRejectionReason } } : {}) };
}

/** Existing-job metadata only. This function never quotes, submits or regenerates. */
export async function readVideoJob(config: VideoConfig, id: string): Promise<VideoJob> {
  return request(config, '/' + encodeURIComponent(id), { stage: 'poll', deadline: Date.now() + 30_000,
    requestTimeoutMs: 15_000, retryDelayMs: 500 }, response => job(response, config.apiKey));
}

type QuoteParameters = { model: string; operation: string; resolution: string; duration_seconds: number };
async function readQuote(response: Response, parameters: QuoteParameters) {
  const invalid = () => new VideoProviderError('VIDEO_PRICING_INVALID', '视频网关报价无效、已过期或参数不匹配；尚未提交生成，请重新获取报价后重试', 'quote');
  let value: Record<string, unknown>;
  try { value = JSON.parse((await boundedBody(response, 32 * 1024)).toString('utf8')); }
  catch (error) { if (error instanceof TypeError) throw error; throw invalid(); }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.pricing_version !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(value.pricing_version)) throw invalid();
  for (const [key, expected] of Object.entries(parameters)) {
    if (value[key] !== undefined && value[key] !== expected) throw invalid();
  }
  let expiresAt: number | undefined;
  if (value.expires_at !== undefined && value.expires_at !== null) {
    expiresAt = typeof value.expires_at === 'string' ? Date.parse(value.expires_at) :
      typeof value.expires_at === 'number' ? value.expires_at * (value.expires_at < 1e12 ? 1000 : 1) : NaN;
    if (!Number.isFinite(expiresAt) || !Number.isFinite(new Date(expiresAt).getTime()) || expiresAt <= Date.now()) throw invalid();
  }
  return { version: value.pricing_version, expiresAt, evidence: videoQuoteEvidence(value, parameters, expiresAt) };
}

/** Resume saved jobs and download authenticated content; never follow provider-supplied URLs. */
export async function generateOriginalClip(input: {
  config: VideoConfig; prompt: string; reference: Buffer; seconds: number; existingJobId?: string;
  frameConstraints?: VideoFrameConstraints; mediaTimingPolicyVersion?: MediaTimingPolicyVersion;
  onDurationEvidence?: (evidence: VideoDurationEvidence) => Promise<void>;
  previousDurationEvidence?: VideoDurationEvidence;
  onSubmitted: (id: string) => Promise<void>; onProgress?: () => Promise<void>;
  onSubmitting?: () => void | Promise<void>; idempotencyKey?: string;
  onQuoteEvidence?: (evidence: VideoQuoteEvidence) => Promise<void>;
  onJobStatus?: (value: VideoJob) => Promise<void>;
  onProviderProgress?: (value: number | null) => Promise<void>;
  onStage?: (stage: string) => Promise<void>;
  pollIntervalMs?: number; timeoutMs?: number; retryDelayMs?: number; requestTimeoutMs?: number;
}) {
  const timingVersion = mediaTimingPolicyVersion(input.mediaTimingPolicyVersion);
  const durationEvidence: VideoDurationEvidence = { version: 2, requestedSeconds: input.seconds,
    reportedMinSeconds: null, reportedMaxSeconds: null, metadataMissing: false, metadataInvalid: false };
  const previous = input.previousDurationEvidence;
  if (timingVersion >= 2 && previous) {
    if (previous.version !== 2 || previous.requestedSeconds !== input.seconds ||
      typeof previous.metadataMissing !== 'boolean' || typeof previous.metadataInvalid !== 'boolean' ||
      (previous.reportedMinSeconds === null) !== (previous.reportedMaxSeconds === null) ||
      previous.reportedMinSeconds !== null && previous.reportedMaxSeconds !== null && previous.reportedMinSeconds > previous.reportedMaxSeconds ||
      [previous.reportedMinSeconds, previous.reportedMaxSeconds].some(value => value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_DECODED_VIDEO_CLIP_SECONDS)))
      throw new VideoProviderError('VIDEO_PROVIDER_DURATION_MISMATCH', '已保存的上游时长信息无效，请核对原任务', 'poll');
    Object.assign(durationEvidence, previous);
  }
  assertVideoFrameConstraints(input.frameConstraints);
  const options = {
    deadline: Date.now() + (input.timeoutMs ?? 12 * 60_000),
    retryDelayMs: input.retryDelayMs ?? 1000, requestTimeoutMs: input.requestTimeoutMs ?? 120_000,
    onProgress: input.onProgress,
  };
  let current: VideoJob;
  let lastStage = '';
  const reportStage = async (stage: string) => {
    if (stage !== lastStage) { lastStage = stage; await input.onStage?.(stage); }
  };
  const reportProviderStatus = async (status: string) => {
    if (status === 'queued') await reportStage('上游任务排队中');
    else if (status === 'in_progress') await reportStage('上游视频生成中');
    else if (status === 'completed') await reportStage('视频镜头已生成，准备下载');
    else if (status === 'failed') await reportStage('上游视频生成失败');
    else if (status === 'cancelled') await reportStage('上游任务已取消');
  };
  const checkDuration = async (value: VideoJob) => {
    const seconds = reportedMediaSeconds(value.seconds);
    if (timingVersion >= 2) {
      const before = JSON.stringify(durationEvidence);
      if (seconds === undefined) durationEvidence.metadataMissing = true;
      else if (!Number.isFinite(seconds)) durationEvidence.metadataInvalid = true;
      else {
        durationEvidence.reportedMinSeconds = Math.min(durationEvidence.reportedMinSeconds ?? seconds, seconds);
        durationEvidence.reportedMaxSeconds = Math.max(durationEvidence.reportedMaxSeconds ?? seconds, seconds);
      }
      if (before !== JSON.stringify(durationEvidence)) await input.onDurationEvidence?.({ ...durationEvidence });
    }
    const mismatches = (value: number) => timingVersion === 3
      ? value < input.seconds || value >= input.seconds + 1
      : Math.abs(value - input.seconds) > (timingVersion === 2 ? MEDIA_SHOT_TOLERANCE_SECONDS : 0) + 1e-9;
    if (timingVersion >= 2 && (durationEvidence.metadataInvalid || [durationEvidence.reportedMinSeconds, durationEvidence.reportedMaxSeconds].some(value => value !== null && mismatches(value))) ||
      seconds !== undefined && (!Number.isFinite(seconds) || mismatches(seconds)))
      throw new VideoProviderError('VIDEO_PROVIDER_DURATION_MISMATCH',
        '视频请求为 ' + input.seconds + ' 秒，上游时长信息无效或超出核对范围。已保留任务号，不会重新提交；请核对服务商时长映射', 'poll');
  };
  if (input.existingJobId) {
    await reportStage('恢复上游视频任务');
    current = await request(input.config, '/' + encodeURIComponent(input.existingJobId), { ...options, stage: 'poll' }, response => job(response, input.config.apiKey));
  } else {
    exactVideoClipSeconds(input.seconds, input.config.model);
    if (!input.prompt.trim() || !input.reference.length) throw new Error('视频生成镜头参数无效');
    const spec = videoRequestSpec(input.config);
    if (spec) await validateSeedanceReference(input.reference);
    const form = new FormData();
    form.append('model', input.config.model); form.append('prompt', input.prompt);
    form.append('seconds', String(input.seconds));
    if (spec) {
      form.append('resolution', spec.resolution); form.append('aspect_ratio', spec.ratio);
      form.append('generate_audio', String(spec.generateAudio));
    } else form.append('size', input.config.size);
    form.append('input_reference', new Blob([new Uint8Array(input.reference)], { type: 'image/png' }), 'product.png');
    // Pricing has a strict four-field schema; audio belongs only to the generation form.
    const parameters: QuoteParameters | null = spec ? { model: input.config.model, operation: spec.operation, resolution: spec.resolution, duration_seconds: input.seconds } : null;
    await reportStage(parameters ? '获取视频网关报价' : '提交视频镜头');
    const quote = parameters ? await request(input.config, '', { ...options, stage: 'quote', body: JSON.stringify(parameters) }, response => readQuote(response, parameters)) : null;
    // Persistence is outside request retries and must finish before a potentially paid POST.
    if (quote) await input.onQuoteEvidence?.(quote.evidence);
    await reportStage('提交视频镜头');
    current = await request(input.config, '', { ...options, stage: 'submit', body: form, operation: spec?.operation,
      pricingVersion: quote?.version, idempotencyKey: spec ? input.idempotencyKey ?? randomUUID() : undefined,
      beforeSubmit: async () => {
        if (quote?.expiresAt !== undefined && quote.expiresAt <= Date.now()) throw new VideoProviderError('VIDEO_PRICING_EXPIRED', '视频网关报价已过期；尚未提交生成，请重新获取报价后重试', 'quote');
        await input.onSubmitting?.();
      } }, response => job(response, input.config.apiKey));
    await input.onSubmitted(current.id);
  }
  const reportProgress = async (value: VideoJob) => {
    const progress = typeof value.progress === 'number' && Number.isFinite(value.progress) && value.progress >= 0 && value.progress <= 100 ? value.progress : null;
    await input.onProviderProgress?.(progress);
  };
  await checkDuration(current);
  await input.onJobStatus?.(current);
  await reportProviderStatus(current.status);
  await reportProgress(current);
  while (!['completed', 'failed', 'cancelled'].includes(current.status)) {
    if (Date.now() >= options.deadline) throw timeoutError('poll');
    await sleep(Math.min(input.pollIntervalMs ?? 4000, options.deadline - Date.now()));
    current = await request(input.config, '/' + encodeURIComponent(current.id), { ...options, stage: 'poll' }, response => job(response, input.config.apiKey));
    await checkDuration(current);
    await input.onJobStatus?.(current);
    await reportProviderStatus(current.status);
    await reportProgress(current);
  }
  if (current.status === 'cancelled') {
    throw new VideoProviderError('VIDEO_PROVIDER_JOB_CANCELLED', '视频服务已取消该镜头任务，已保留任务号；不会自动重新提交或下载，请核对上游任务', 'poll');
  }
  if (current.status === 'failed') {
    const failure = new VideoProviderError('VIDEO_PROVIDER_JOB_FAILED', current.error?.message ?? '上游视频任务执行失败；已保留任务号及成功镜头', 'poll',
      undefined, current.error?.code, current.error?.upstreamRequestId);
    failure.contentRejectionReason = current.error?.contentRejectionReason;
    throw failure;
  }
  await reportStage('下载已生成视频');
  const bytes = await request(input.config, '/' + encodeURIComponent(current.id) + '/content',
    { ...options, stage: 'download' }, response => boundedBody(response, 100 * 1024 * 1024));
  if (bytes.length < 100 || bytes.toString('ascii', 4, 8) !== 'ftyp') throw new Error('视频服务未返回有效MP4，不能作为新镜头');
  return { bytes, providerJobId: current.id, ...(timingVersion >= 2 ? { durationEvidence } : {}) };
}
