import { apiBaseUrl } from './api-config';
import { fetchApiJson } from './api-json';

export function createVideoFavoritesApi(baseUrl = apiBaseUrl, fetchImpl: typeof fetch = fetch) {
  async function request<T>(path = '', method = 'GET', signal?: AbortSignal): Promise<T> {
    const { response, body } = await fetchApiJson<{ data: T; error?: { message?: string } }>(
      baseUrl.replace(/\/$/, '') + '/api/v1/video-favorites' + path,
      { method, credentials: 'include', signal }, fetchImpl,
    );
    if (!response.ok || body.error) throw new Error('收藏同步失败，请重试');
    return body.data;
  }
  return {
    list: (signal?: AbortSignal) => request<string[]>('', 'GET', signal),
    set: (id: string, favorite: boolean) => request<{ id: string; favorite: boolean }>('/' + encodeURIComponent(id), favorite ? 'PUT' : 'DELETE'),
  };
}
export const videoFavoritesApi = createVideoFavoritesApi();
