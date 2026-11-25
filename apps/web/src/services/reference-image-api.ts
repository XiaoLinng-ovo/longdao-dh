import { apiBaseUrl } from './api-config';
import { captureRequestIdentity } from './request-identity';

export type OptimizationMessage = { id: string; role: 'user' | 'assistant'; text: string; imageAssetId?: string };
export type OptimizationConversation = { id: string; messages: OptimizationMessage[] };
export type OptimizationInput = { requestId: string; action: 'edit'; text: string; imageAssetId?: string };
export class OptimizationApiError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}
async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const context = captureRequestIdentity();
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (context.identity) {
    headers.set('X-Expected-User-ID', context.identity.userId);
    headers.set('X-Expected-Workspace-ID', context.identity.workspaceId ?? 'none');
  }
  const response = await fetch(apiBaseUrl.replace(/\/$/, '') + '/api/v1/' + path, {
    method: body === undefined ? 'GET' : 'POST', credentials: 'include',
    signal, headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  context.assertCurrent();
  if (!response.ok || result.error) throw new OptimizationApiError(result.error?.message ?? '图片优化请求失败', result.error?.code ?? 'REQUEST_FAILED');
  return result.data as T;
}
export const referenceImageApi = {
  create: () => request<OptimizationConversation>('reference-image-conversations', {}),
  send: (id: string, input: OptimizationInput) => request<OptimizationConversation>('reference-image-conversations/' + encodeURIComponent(id) + '/messages', input),
  prepareMainImage: (productId: string, expectedVersion: string, signal?: AbortSignal) =>
    request<{ assetId: string; sourceVersion: string }>('fission-pipeline/products/' + encodeURIComponent(productId) + '/main-image/reference', { expectedVersion }, signal),
};
