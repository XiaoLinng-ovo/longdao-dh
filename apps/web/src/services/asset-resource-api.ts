import { apiBaseUrl } from './api-config';

type Envelope<T> = { data: T; error?: { message?: string } | null };

export async function saveAssetToResourceCenter(assetId: string, title?: string, signal?: AbortSignal): Promise<void> {
  const response = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/assets/${encodeURIComponent(assetId)}/resource-center`, {
    method: 'POST', credentials: 'include', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(title?.trim() ? { title: title.trim() } : {}),
  });
  const result = await response.json() as Envelope<{resourceCenter?:{saved:boolean;itemId:string|null}}> ;
  if (!response.ok || result.error) throw new Error(result.error?.message ?? '保存到资源中心失败，请稍后重试');
  if(!result.data?.resourceCenter?.saved||!result.data.resourceCenter.itemId)throw new Error('尚未收到资源中心保存回执，请刷新核对');
}
