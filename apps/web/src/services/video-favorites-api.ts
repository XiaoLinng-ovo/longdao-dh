import { apiBaseUrl } from './api-config';
import { fetchApiJson } from './api-json';

export const videoMarksChanged = 'resource-center:video-marks-changed';
export type VideoMarkResult = {id:string;favorite?:boolean;liked?:boolean;resourceCenter?:{saved:boolean;itemId:string|null}};
export function createVideoFavoritesApi(baseUrl = apiBaseUrl, fetchImpl: typeof fetch = fetch, kind: 'favorite' | 'like' = 'favorite') {
  async function request<T>(path = '', method = 'GET', signal?: AbortSignal): Promise<T> {
    const root=baseUrl.endsWith('/')?baseUrl.slice(0,-1):baseUrl;
    const { response, body } = await fetchApiJson<{ data: T; error?: { message?: string } }>(
      root + '/api/v1/' + (kind === 'like' ? 'video-likes' : 'video-favorites') + path,
      { method, credentials: 'include', signal }, fetchImpl,
    );
    if (!response.ok || body.error) throw new Error(kind==='like'?'喜欢同步失败，请重试':'收藏同步失败，请重试');
    return body.data;
  }
  return {
    list: (signal?: AbortSignal) => request<string[]>('', 'GET', signal),
    set: async (id: string, enabled: boolean, signal?: AbortSignal) => {
      const result = await request<VideoMarkResult>('/' + encodeURIComponent(id), enabled ? 'PUT' : 'DELETE', signal);
      if (!signal?.aborted) window.dispatchEvent(new Event(videoMarksChanged));
      return result;
    },
  };
}
export const videoFavoritesApi = createVideoFavoritesApi();
export const videoLikesApi = createVideoFavoritesApi(apiBaseUrl, fetch, 'like');
