import { apiBaseUrl } from './api-config';

type Envelope<T> = { data: T; error?: { message?: string } | null };

export async function saveAssetToResourceCenter(assetId: string, title?: string): Promise<void> {
  const response = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/assets/${encodeURIComponent(assetId)}/resource-center`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(title?.trim() ? { title: title.trim() } : {}),
  });
  const result = await response.json() as Envelope<unknown>;
  if (!response.ok || result.error) throw new Error(result.error?.message ?? '保存到资源中心失败，请稍后重试');
}
