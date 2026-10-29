import { apiBaseUrl } from './api-config';
import { createVideoDownloadApi, type VideoDownloadBatch } from './video-download-api';

export interface VideoPreviewSource {
  materialId: string;
  previewUrl: string;
  expiresAt: string;
  coverUrl?: string;
}
export type VideoUploadPhase = 'uploading' | 'verifying';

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
  return {
    resolve,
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
