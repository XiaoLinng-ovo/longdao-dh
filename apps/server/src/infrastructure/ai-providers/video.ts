import type { VideoSettings } from '../../modules/fission-original.js';
import { exactVideoClipSeconds } from './video-duration.js';

export type VideoConfig = VideoSettings & { baseUrl: string; apiKey: string };
type VideoJob = { id: string; status: string; progress?: number; seconds?: string | number };
type Stage = 'submit' | 'poll' | 'download';
const stageNames: Record<Stage, string> = { submit: '提交视频镜头', poll: '查询视频生成进度', download: '下载已生成视频' };
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class VideoProviderError extends Error {
  constructor(public code: string, message: string, public stage: Stage, public httpStatus?: number) {
    super(message);
    this.name = 'VideoProviderError';
  }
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

function endpoint(config: VideoConfig, path: string) {
  const base = config.baseUrl.trim().replace(/\/+$/, '');
  return base + (base.endsWith('/v1') ? '' : '/v1') + '/videos' + path;
}

type RequestOptions = {
  stage: Stage; deadline: number; body?: FormData; retryDelayMs: number; requestTimeoutMs: number;
  onProgress?: () => Promise<void>;
};

function timeoutError(stage: Stage) {
  return new VideoProviderError('VIDEO_GENERATION_TIMEOUT',
    '镜头生成或下载超时，已保存的镜头和服务端任务号会保留，可在任务中心重试继续处理', stage);
}

function transientStatus(status: number) {
  return [408, 429, 500, 502, 503, 504].includes(status);
}

async function request<T>(config: VideoConfig, path: string, options: RequestOptions, read: (response: Response) => Promise<T>): Promise<T> {
  // Only reads can be safely retried. A failed POST may already have incurred a charge.
  const maxRetries = options.body ? 0 : 3;
  for (let attempt = 0; ; attempt++) {
    await options.onProgress?.();
    const remaining = options.deadline - Date.now();
    if (remaining <= 0) throw timeoutError(options.stage);
    let failure: VideoProviderError;
    try {
      const response = await fetch(endpoint(config, path), {
        method: options.body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + config.apiKey },
        ...(options.body ? { body: options.body } : {}),
        signal: AbortSignal.timeout(Math.max(1, Math.min(options.requestTimeoutMs, remaining))), redirect: 'error',
      });
      if (response.ok) return await read(response);
      await response.body?.cancel().catch(() => undefined);
      failure = new VideoProviderError('VIDEO_PROVIDER_HTTP_ERROR',
        stageNames[options.stage] + '接口返回 HTTP ' + response.status +
        (options.body ? '，请求时长为 ' + options.body.get('seconds') + ' 秒；请确认该模型支持此时长及商品参考图。不会自动改用更长档位，提交结果需核对后再重试' : '；已提交任务号和已完成镜头会保留，可重试继续处理'),
        options.stage, response.status);
      if (!transientStatus(response.status)) throw failure;
    } catch (error) {
      if (error instanceof VideoProviderError) throw error;
      // Payload validation failures are not network outages and must fail immediately.
      if (!(error instanceof TypeError) && !(error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name))) throw error;
      failure = new VideoProviderError(options.body ? 'VIDEO_SUBMISSION_UNCERTAIN' : 'VIDEO_PROVIDER_CONNECTION_FAILED',
        options.body ? '视频镜头提交连接失败或超时，提交结果尚不明确；为避免重复付费不会自动再次提交，请先核对服务商任务' :
          stageNames[options.stage] + '连接失败或超时；已提交的镜头任务和已完成镜头会保留，可重试继续处理', options.stage);
    }
    if (attempt >= maxRetries) throw failure;
    const remainingAfterRequest = options.deadline - Date.now();
    if (remainingAfterRequest <= 0) throw timeoutError(options.stage);
    await sleep(Math.min(options.retryDelayMs * 2 ** attempt, remainingAfterRequest));
  }
}

async function job(response: Response): Promise<VideoJob> {
  // Read failures stay distinguishable from malformed JSON so interrupted bodies can be retried.
  const bytes = await boundedBody(response, 128 * 1024);
  let value: VideoJob;
  try { value = JSON.parse(bytes.toString()); } catch { throw new Error('视频接口未返回有效任务JSON'); }
  if (!value || typeof value.id !== 'string' || !value.id || value.id.length > 300 ||
      !['queued', 'in_progress', 'completed', 'failed'].includes(value.status)) {
    throw new Error('视频接口返回不兼容的任务状态，须使用标准异步 Videos 接口');
  }
  return value;
}

/** Resume saved jobs and download authenticated content; never follow provider-supplied URLs. */
export async function generateOriginalClip(input: {
  config: VideoConfig; prompt: string; reference: Buffer; seconds: number; existingJobId?: string;
  onSubmitted: (id: string) => Promise<void>; onProgress?: () => Promise<void>;
  onProviderProgress?: (value: number | null) => Promise<void>;
  pollIntervalMs?: number; timeoutMs?: number; retryDelayMs?: number; requestTimeoutMs?: number;
}) {
  exactVideoClipSeconds(input.seconds, input.config.model);
  if (!input.prompt.trim() || input.prompt.length > 12000 || !input.reference.length) {
    throw new Error('视频生成镜头参数无效');
  }
  const options = {
    deadline: Date.now() + (input.timeoutMs ?? 12 * 60_000),
    retryDelayMs: input.retryDelayMs ?? 1000, requestTimeoutMs: input.requestTimeoutMs ?? 120_000,
    onProgress: input.onProgress,
  };
  let current: VideoJob;
  const checkDuration = (value: VideoJob) => {
    if (value.seconds !== undefined && Number(value.seconds) !== input.seconds) throw new VideoProviderError('VIDEO_PROVIDER_DURATION_MISMATCH',
      '视频请求为 ' + input.seconds + ' 秒，上游任务返回 ' + value.seconds + ' 秒。已保留任务号，不会重新提交或压缩掩盖差异，请核对中转模型时长映射', 'poll');
  };
  if (input.existingJobId) {
    current = await request(input.config, '/' + encodeURIComponent(input.existingJobId), { ...options, stage: 'poll' }, job);
  } else {
    const form = new FormData();
    form.append('model', input.config.model); form.append('prompt', input.prompt);
    form.append('seconds', String(input.seconds)); form.append('size', input.config.size);
    form.append('input_reference', new Blob([new Uint8Array(input.reference)], { type: 'image/png' }), 'product.png');
    current = await request(input.config, '', { ...options, stage: 'submit', body: form }, job);
    await input.onSubmitted(current.id);
  }
  const reportProgress = async (value: VideoJob) => {
    const progress = typeof value.progress === 'number' && Number.isFinite(value.progress) && value.progress >= 0 && value.progress <= 100 ? value.progress : null;
    await input.onProviderProgress?.(progress);
  };
  checkDuration(current);
  await reportProgress(current);
  while (current.status !== 'completed' && current.status !== 'failed') {
    if (Date.now() >= options.deadline) throw timeoutError('poll');
    await sleep(Math.min(input.pollIntervalMs ?? 4000, options.deadline - Date.now()));
    current = await request(input.config, '/' + encodeURIComponent(current.id), { ...options, stage: 'poll' }, job);
    checkDuration(current);
    await reportProgress(current);
  }
  if (current.status === 'failed') {
    throw new VideoProviderError('VIDEO_PROVIDER_JOB_FAILED', '视频服务生成该镜头失败，请检查模型限制；不会使用参考视频画面代替', 'poll');
  }
  const bytes = await request(input.config, '/' + encodeURIComponent(current.id) + '/content',
    { ...options, stage: 'download' }, response => boundedBody(response, 100 * 1024 * 1024));
  if (bytes.length < 100 || bytes.toString('ascii', 4, 8) !== 'ftyp') throw new Error('视频服务未返回有效MP4，不能作为新镜头');
  return { bytes, providerJobId: current.id };
}
