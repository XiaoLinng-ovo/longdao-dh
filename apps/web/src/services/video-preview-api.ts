import { apiBaseUrl } from './api-config';
import { createVideoDownloadApi, type DownloadStatus, type VideoDownloadBatch } from './video-download-api';

export interface VideoPreviewSource {
  materialId: string;
  previewUrl: string;
  expiresAt: string;
  coverUrl?: string;
}
export type VideoUploadPhase = 'downloading' | 'uploading' | 'verifying';
export interface VideoPreviewDownloadProgress {
  batchId: string;
  jobId: string;
  status: DownloadStatus;
  attempts: number;
  elapsedMs: number;
  browserAgent?: VideoDownloadBatch['browserAgent'];
}

export function createVideoPreviewApi(baseUrl = apiBaseUrl, fetchImpl: typeof fetch = fetch) {
  const downloads = createVideoDownloadApi(baseUrl, fetchImpl);
  async function request<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/api/v1/video-materials/${path}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal,
    });
    const payload = await response.json();
    if (!response.ok || payload.error) throw new Error(payload.error?.message ?? '视频预览请求失败');
    return payload.data as T;
  }
  const resolve = async (sourceId: string, signal?: AbortSignal): Promise<VideoPreviewSource | null> => {
    const result = await request<VideoPreviewSource | null>('preview', { sourceId }, signal);
    const mediaUrl = (url?: string) => url?.startsWith('/api/') ? baseUrl.replace(/\/$/, '') + url : url;
    return result ? { ...result, previewUrl: mediaUrl(result.previewUrl)!, coverUrl: mediaUrl(result.coverUrl) } : null;
  };
  const waitForDownload = async (
    initial: VideoDownloadBatch,
    sourceId: string,
    onProgress: (progress: VideoPreviewDownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<VideoPreviewSource> => {
    const startedAt = Date.now();
    const deadline = startedAt + 10 * 60_000;
    let current = initial;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new DOMException('视频预览请求已取消', 'AbortError');
      const job = current.jobs[0];
      if (!job) throw new Error('后台下载任务未创建，请重试');
      onProgress({
        batchId: current.id,
        jobId: job.id,
        status: job.status,
        attempts: job.attempts,
        elapsedMs: Date.now() - startedAt,
        browserAgent: current.browserAgent,
      });
      if (job.status === 'succeeded') {
        await downloads.acknowledge(current.id).catch(() => undefined);
        const preview = await resolve(sourceId);
        if (!preview) throw new Error('原视频已入库，但暂时无法获取播放地址，请刷新重试');
        return preview;
      }
      if (job.status === 'failed' || job.status === 'cancelled') {
        throw new Error(job.error || '原视频下载失败，请稍后重试或上传本地视频');
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 1000));
      current = await downloads.get(current.id);
    }
    throw new Error('原视频下载等待超过 10 分钟，后台任务可能仍在处理，请稍后刷新查看');
  };
  return {
    resolve,
    async reuse(sourceId: string, productIds: string[], resourceId: string): Promise<VideoPreviewSource> {
      const batch = await request<VideoDownloadBatch>('preview-upload', { sourceId, productIds, requestKey: crypto.randomUUID() });
      if (!batch.jobs[0]) throw new Error('原视频补传任务未创建');
      try {
        if (!batch.ready) {
          const result = await downloads.reuse(batch.id, batch.jobs[0].id, resourceId);
          if (!result.ready) throw new Error('视频尚未完成引用校验');
        }
      } catch (error) {
        await downloads.cancel(batch.id).catch(() => undefined);
        throw error;
      }
      await downloads.acknowledge(batch.id).catch(() => undefined);
      const preview = await resolve(sourceId);
      if (!preview) throw new Error('文件已引用，但暂时无法获取播放地址，请刷新重试');
      return preview;
    },
    async download(sourceId: string, productIds: string[], onProgress: (progress: VideoPreviewDownloadProgress) => void): Promise<VideoPreviewSource> {
      const batch = await request<VideoDownloadBatch>('preview-download', { sourceId, productIds, requestKey: crypto.randomUUID() });
      return waitForDownload(batch, sourceId, onProgress);
    },
    async resumeDownload(
      sourceId: string,
      onProgress: (progress: VideoPreviewDownloadProgress) => void,
      signal?: AbortSignal,
    ): Promise<VideoPreviewSource | null> {
      const batch = await request<VideoDownloadBatch | null>('preview-download-progress', { sourceId }, signal);
      return batch ? waitForDownload(batch, sourceId, onProgress, signal) : null;
    },
    async openBrowserLogin(batchId: string): Promise<void> {
      await downloads.openBrowserLogin(batchId);
    },
    async continueBrowserDownload(
      sourceId: string,
      batchId: string,
      onProgress: (progress: VideoPreviewDownloadProgress) => void,
    ): Promise<VideoPreviewSource> {
      const batch = await downloads.continueAfterBrowserLogin(batchId);
      return waitForDownload(batch, sourceId, onProgress);
    },
    async upload(sourceId: string, productIds: string[], file: File, onPhase: (phase: VideoUploadPhase) => void): Promise<VideoPreviewSource> {
      if (!file.size || file.size > 250 * 1024 * 1024) throw new Error('请选择 250MB 以内的有效视频文件');
      onPhase('uploading');
      const batch = await request<VideoDownloadBatch>('preview-upload', { sourceId, productIds, requestKey: crypto.randomUUID() });
      try {
        const result = await downloads.upload(batch.id, batch.jobs[0].id, file, () => onPhase('verifying'));
        if (!result.ready || !result.jobs[0]?.materialId) throw new Error('视频尚未完成入库校验');
        await downloads.acknowledge(batch.id).catch(() => undefined);
      } catch (error) {
        // A preview-only batch is never restored into the fission selection flow.
        await downloads.cancel(batch.id).catch(() => undefined);
        throw error;
      }
      const preview = await resolve(sourceId);
      if (!preview) throw new Error('文件已入库，但暂时无法获取播放地址，请刷新重试');
      return preview;
    },
  };
}

export type VideoPreviewApi = ReturnType<typeof createVideoPreviewApi>;
export const videoPreviewApi = createVideoPreviewApi();
