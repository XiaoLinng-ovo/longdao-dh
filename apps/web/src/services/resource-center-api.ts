import { apiBaseUrl } from './api-config';
import { storageUploadError } from './storage-upload-error';
import type { ProductSelectionSnapshot } from '../features/workspace/types';

export type ResourceCategory = 'image' | 'video' | 'ai-video';
export type ResourceSource = 'upload' | 'manual' | 'favorite' | 'like' | 'snapshot' | 'generation';
export type ResourceStatus = 'ready' | 'pending' | 'processing' | 'failed' | 'cancelled' | 'unavailable';
export interface ResourceItem {
  memberIds?:string[]; assetIds?:string[]; duplicateCount?:number;
  id: string; title: string; category: ResourceCategory; assetId: string | null; materialId: string | null;
  generationTaskId: string | null; variantIndex: number | null; subtype: string | null;
  hiddenAt?:string|null; taskStatus?:string|null; progress?:number|null; progressInfo?:{kind?:string;stage?:string}|null;
  taskError?:string|null; batchId?:string|null; batchItemId?:string|null; recreationSessionId?:string|null;
  revision?:number|null; generationVersion?:number|null; workspaceUrl?:string|null;
  productId: string | null; savedAt: string; expiresAt?: string; createdAt: string; coverUrl: string | null;
  sources: { type: ResourceSource; id: string; slot: string; createdAt: string; context?:{productId?:string;title?:string;historicalBackfill?:boolean} }[];
  favorite: boolean; liked: boolean; width: number | null; height: number | null;
  durationSeconds: number | null; mimeType: string | null; byteSize: number | null; status: ResourceStatus;
  permittedActions: { preview: boolean; download: boolean; openWorkspace: boolean };
}
export interface ResourceFilters {
  category: ResourceCategory; q?: string; source?: ResourceSource; status?: ResourceStatus;
  productId?: string; snapshotId?:string; generationTaskId?:string; from?: string; to?: string; sort?: 'newest' | 'oldest'; visibility?:'visible'|'hidden';
}
export type SnapshotDetail = ProductSelectionSnapshot & {items:{id:string;productId:string|null;
  productSnapshot:{title:string;imageSourceUrl?:string|null;external_id?:string;[key:string]:unknown};slot:string;
  imageAssetId:string|null;archiveStatus:'pending'|'ready'|'failed'|'missing';archiveError:string|null;archiveAttempts:number;historicalBackfill:boolean}[]};
export interface ResourcePage { items: ResourceItem[]; total: number; pageInfo: { hasMore: boolean; nextCursor: string | null } }
export interface ResourceSummary { categories: Record<ResourceCategory, number>; total: number }
export interface ResourceArchiveHealth {
  generation: { tasks:number; missingSources:number; exhaustedTasks:number; missingOutputTasks?:number };
  snapshots: { snapshots:number; failed:number; missing:number; pending:number };
  checkedAt:string;
}
export interface GenerationArchiveIssue {
  id:string; status:string; createdAt:string; missingSources:number; recoveryEvents:number; recoveryExhausted:boolean; attempts:number; outputMissing?:boolean;
}
export interface SnapshotArchiveIssue { id:string; name:string; createdAt:string; failed:number; missing:number; pending:number }
export interface ArchiveIssuePage { items:(GenerationArchiveIssue|SnapshotArchiveIssue)[]; pageInfo:{hasMore:boolean;nextCursor:string|null} }
export interface ResourceAcknowledgment { saved: boolean; itemId: string | null; outcome?:'new'|'reused'|'restored'|'resaved' }
export function resourceSavedMessage(receipt:ResourceAcknowledgment){
  return receipt.outcome==='reused'?'该图片已在资源中心，已复用':receipt.outcome==='restored'?'该图片已恢复到资源中心':
    receipt.outcome==='resaved'?'图片已重新保存到资源中心':'已保存到资源中心';
}
const imageUploadAttempts=new WeakMap<File,Map<string,string>>();
export function imageUploadAttempt(file:File,title=''){let attempts=imageUploadAttempts.get(file);if(!attempts){attempts=new Map();imageUploadAttempts.set(file,attempts);}let id=attempts.get(title);if(!id){id=crypto.randomUUID();attempts.set(title,id);}return id;}
export interface ImageSimilarityPage {pairs:{left:ResourceItem;right:ResourceItem;distance:number}[];coverage:{total:number;indexed:number};
  hasMore:boolean;nextCursor:string|null;truncated:boolean;candidateLimit:number;algorithm:string}
export interface ResourceUploadResult { resourceCenter: ResourceAcknowledgment; warning?: string }
export type VideoUploadAttempt={id:string;file:File;title:string;productId?:string;uploaded:boolean;signed?:{url:string;provider:string;bucket:string;objectKey:string};asset?:{id:string;resourceCenter?:ResourceAcknowledgment};complete?:boolean};
export function createVideoUploadAttempt(file:File,title:string,productId?:string):VideoUploadAttempt{return{id:crypto.randomUUID(),file,title:title.trim(),productId,uploaded:false};}
export type ResourcePurpose = 'reference-image' | 'brand-image' | 'reference-video' | 'original-video';
export interface ResourceSelection { resourceId: string; assetId: string; materialId?: string; title: string }
export type ObjectCheckStatus = 'present'|'missing'|'access-denied'|'unreachable'|'size-mismatch'|'unchecked';
export interface ResourceObjectPage { summary:{status:ObjectCheckStatus;count:number}[];items:{id:string;status:ObjectCheckStatus;byteSize:string;observedBytes:string|null;checkedAt:string|null}[];pageInfo:{hasMore:boolean;nextCursor:string|null} }
type Envelope<T> = { data: T; requestId?:string; error?: { message?: string } | null };
const root = apiBaseUrl.replace(/\/$/, '');
export const resourceCenterKey = ['resource-center'] as const;
export function resourceMediaUrl(path: string): string { return path.startsWith('/api/') ? root + path : path; }
export function resourceContentUrl(item: ResourceItem): string {
  return resourceMediaUrl(item.assetId ? '/api/v1/assets/' + encodeURIComponent(item.assetId) + '/content'
    : '/api/v1/video-materials/' + encodeURIComponent(item.materialId ?? '') + '/media');
}
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  init.signal?.throwIfAborted();
  const response = await fetch(root + '/api/v1/' + path, { credentials: 'include', ...init });
  let body: Envelope<T>;
  try { body = await response.json() as Envelope<T>; }
  catch { throw new Error('资源服务返回异常，请稍后重试 (' + response.status + ')'); }
  if (!response.ok || body.error) throw Object.assign(new Error(body.error?.message ?? '资源请求失败 (' + response.status + ')'), {status:response.status,requestId:body.requestId});
  return body.data;
}
function post<T>(path: string, body: unknown, signal?: AbortSignal,attemptId?:string) {
  return request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json',...(attemptId?{'X-Upload-Attempt-Id':attemptId}:{}) }, body: JSON.stringify(body), signal });
}
function acknowledged(result: { resourceCenter?: ResourceAcknowledgment }): ResourceAcknowledgment {
  if (!result.resourceCenter?.saved || !result.resourceCenter.itemId) throw new Error('文件已上传，但尚未确认归档；请刷新资源中心核对，勿重复上传');
  return result.resourceCenter;
}
export const resourceCenterApi = {
  storageHealth(after:string|null,signal?:AbortSignal){return request<ResourceObjectPage>('resource-center/health/storage?pageSize=20'+(after?'&after='+encodeURIComponent(after):''),{signal});},
  checkStorage(assetIds:string[],signal?:AbortSignal){return post<{items:{id:string;status:Exclude<ObjectCheckStatus,'unchecked'>;observedBytes:number|null;checkedAt:string}[];failed:{id:string;code:string}[]}>('resource-center/health/storage/check',{assetIds},signal);},
  resolve(resourceIds: string[], purpose: Exclude<ResourcePurpose, 'original-video'>, options: { recreationSessionId?: string; rightsConfirmed?: boolean } = {}, signal?: AbortSignal) {
    return post<{ items: ResourceSelection[] }>('resource-center/resolve', { resourceIds, purpose, ...options }, signal);
  },
  similar(threshold=24,after?:string,signal?:AbortSignal){return request<ImageSimilarityPage>('resource-center/image-similarity?threshold='+threshold+(after?'&after='+encodeURIComponent(after):''),{signal});},
  health(signal?:AbortSignal) { return request<ResourceArchiveHealth>('resource-center/health',{signal}); },
  healthIssues(kind:'generation'|'snapshot',after:string|null,signal?:AbortSignal) {
    const query=new URLSearchParams({kind,pageSize:'20'});
    if(after)query.set('after',after);
    return request<ArchiveIssuePage>('resource-center/health/issues?'+query,{signal});
  },
  repairGeneration(id:string,signal?:AbortSignal) {
    return post<{taskId:string;repaired:boolean}>('resource-center/generation/'+encodeURIComponent(id)+'/repair',{},signal);
  },
  activeGenerations(signal?:AbortSignal){return request<{items:{id:string}[];hasMore:boolean}>('resource-center/active-generations',{signal});},
  generation(id:string,signal?:AbortSignal){return request<{id:string;status:string;items:ResourceItem[];savedCount?:number;outputState?:'saved'|'pending'|'unavailable'|'missing'|'none'|'expired'}>('resource-center/generation/'+encodeURIComponent(id),{signal});},
  manage(ids:string[],action:'hide'|'restore',signal?:AbortSignal){return post<{succeeded:string[];failed:{id:string;code:string}[]}>('resource-center/manage',{ids,action},signal);},
  rename(id:string,title:string,signal?:AbortSignal){return request<{id:string;title:string}>('resource-center/items/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({title}),signal});},
  snapshots(page=1,signal?:AbortSignal) {return request<{items:ProductSelectionSnapshot[];total:number}>('selection-snapshots?mine=true&page='+page+'&pageSize=20',{signal});},
  snapshot(id:string,signal?:AbortSignal) {return request<SnapshotDetail>('selection-snapshots/'+encodeURIComponent(id),{signal});},
  retrySnapshotImages(id:string,signal?:AbortSignal) {return post<{queued:boolean}>('selection-snapshots/'+encodeURIComponent(id)+'/retry-images',{},signal);},
  list(filters: ResourceFilters, cursor: string | null, signal?: AbortSignal) {
    const query = new URLSearchParams({ pageSize: '24' });
    for (const [key, value] of Object.entries({ ...filters, cursor })) if (value) query.set(key, value);
    return request<ResourcePage>('resource-center/items?' + query, { signal });
  },
  summary(signal?: AbortSignal) { return request<ResourceSummary>('resource-center/summary', { signal }); },
  detail(id: string, signal?: AbortSignal, visibility:'visible'|'hidden'='visible') { return request<ResourceItem>('resource-center/items/' + encodeURIComponent(id)+'?visibility='+visibility, { signal }); },
  async uploadImage(file: File, title: string, signal?: AbortSignal): Promise<ResourceUploadResult> {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 8 * 1024 * 1024) throw new Error('请选择 8MB 以内的 PNG、JPEG 或 WebP 图片');
    const asset = await request<{ id: string; resourceCenter?: ResourceAcknowledgment }>('assets/images', {
      method: 'POST', headers: { 'Content-Type': file.type, 'X-Upload-Attempt-Id':imageUploadAttempt(file,title.trim()), 'X-Resource-Title':encodeURIComponent(title.trim()) }, body: file, signal,
    });
    const resourceCenter = acknowledged(asset);
    return { resourceCenter };
  },
  async uploadVideo(file: File, title: string, productId?: string, signal?: AbortSignal,attempt=createVideoUploadAttempt(file,title,productId)): Promise<ResourceUploadResult> {
    if (file.type !== 'video/mp4' || !file.size || file.size > 250 * 1024 * 1024) throw new Error('请选择 250MB 以内的 MP4 视频');
    if(attempt.file!==file||attempt.title!==title.trim()||attempt.productId!==productId)throw new Error('上传参数已变化，请重新选择文件');
    if(!attempt.uploaded){
    const signed = await post<{ url: string; provider: string; bucket: string; objectKey: string }>('assets/upload-url', {
      assetType: 'video', mimeType: file.type, objectKey: 'uploads/' + attempt.id + '.mp4',
    }, signal);attempt.signed=signed;
    signal?.throwIfAborted();
    const uploaded = await fetch(signed.url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file, signal });
    if (!uploaded.ok) throw await storageUploadError(uploaded);
    signal?.throwIfAborted();attempt.uploaded=true;
    }
    const signed=attempt.signed!;
    const asset = attempt.asset??await post<{ id: string; resourceCenter?: ResourceAcknowledgment }>('assets', {
      storageProvider: signed.provider, bucket: signed.bucket, objectKey: signed.objectKey,
      assetType: 'video', mimeType: file.type, byteSize: file.size,
    }, signal,attempt.id);signal?.throwIfAborted();attempt.asset=asset;
    const resourceCenter = acknowledged(asset);
    try {
      if(!attempt.complete)await post('video-materials', { assetId: asset.id, title: title.trim(), ...(productId ? { productId } : {}), sourcePlatform: '本地上传' }, signal,attempt.id);
      signal?.throwIfAborted();attempt.complete=true;
    } catch(error) {signal?.throwIfAborted();if(error&&typeof error==='object'&&'name' in error&&error.name==='AbortError')throw error;return { resourceCenter, warning: '视频已保存到资源中心，但业务素材登记失败；请勿重复上传文件' }; }
    return { resourceCenter };
  },
  async download(item: ResourceItem, signal?: AbortSignal) {
    if (!item.permittedActions.download || !item.assetId) throw new Error('该资源当前不可下载');
    const response = await fetch(resourceContentUrl(item), { credentials: 'include', signal });
    if (!response.ok) throw new Error('资源下载失败 (' + response.status + ')');
    const blob = await response.blob();
    if (signal?.aborted) throw new DOMException('下载已取消', 'AbortError');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const extension = item.mimeType?.split('/')[1]?.split('+')[0] ?? (item.category === 'image' ? 'png' : 'mp4');
    const name = item.title.replace(/[\\/:*?"<>|]/g, '-');
    link.download = name.toLowerCase().endsWith('.' + extension) ? name : name + '.' + extension;
    document.body.appendChild(link);
    try { link.click(); } finally { link.remove(); URL.revokeObjectURL(url); }
  },
};
