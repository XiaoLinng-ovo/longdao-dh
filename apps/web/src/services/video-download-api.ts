import { apiBaseUrl } from './api-config';
import { storageUploadError } from './storage-upload-error';
export type DownloadStatus='queued'|'awaiting_rpa'|'downloading'|'uploading'|'verifying'|'succeeded'|'failed'|'cancelled';
export type VideoDownloadPurpose='selection'|'bulk';
export interface VideoDownloadHistory {id:string;createdAt:string;purpose:VideoDownloadPurpose;total:number;succeeded:number;failed:number;active:number;pausedAt?:string|null}
export interface VideoDownloadJob { id:string;batchId:string;sourceId:string;sourceUrl:string;downloadUrl?:string|null;productId:string;title:string;mode:'direct'|'browser'|'resolve';status:DownloadStatus;attempts:number;error:string|null;materialId:string|null;preparationMethod?:'shared_reference'|'workspace_existing'|'download' }
export interface VideoDownloadBatch {id:string;workspaceId:string;purpose:VideoDownloadPurpose;selection?:{sourceIds:string[];productIds:string[]};createdAt?:string;pausedAt?:string|null;ready:boolean;jobs:VideoDownloadJob[];agent:{state:string;detail:string;online:boolean};browserAgent?:{state:string;detail:string;online:boolean;lastHeartbeatAt?:string|null}}
export function createVideoDownloadApi(baseUrl=apiBaseUrl,fetchImpl:typeof fetch=fetch){
 const request=async<T>(path:string,body?:unknown):Promise<T>=>{
  const response=await fetchImpl(baseUrl.replace(/\/$/,'')+'/api/v1/video-downloads'+path,{credentials:'include',...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const payload=await response.json();
  if(!response.ok||payload.error)throw new Error(payload.error?.message??'视频下载请求失败');
  return payload.data as T;
 };
 return {
  active:()=>request<VideoDownloadBatch|null>('/active'),
  history:()=>request<VideoDownloadHistory[]>('/history'),
  get:(id:string)=>request<VideoDownloadBatch>('/'+id),
  resume:(id:string)=>request<VideoDownloadBatch>('/'+id+'/resume',{}),
  create:(sourceIds:string[],productIds:string[],requestKey:string,purpose:VideoDownloadPurpose='selection')=>request<VideoDownloadBatch>('',{sourceIds,productIds,requestKey,purpose}),
  retry:(batchId:string,jobId:string)=>request<VideoDownloadBatch>('/'+batchId+'/jobs/'+jobId+'/retry',{}),
  openBrowserLogin:(batchId:string)=>request<VideoDownloadBatch>('/'+batchId+'/browser-login',{}),
  continueAfterBrowserLogin:(batchId:string)=>request<VideoDownloadBatch>('/'+batchId+'/browser-login/continue',{}),
  startBrowserAgent:(batchId:string)=>request<VideoDownloadBatch>('/'+batchId+'/browser-agent/start',{}),
  supplyUrl:(batchId:string,jobId:string,url:string)=>request<VideoDownloadBatch>('/'+batchId+'/jobs/'+jobId+'/download-url',{url:url.trim()}),
  cancel:(id:string)=>request<VideoDownloadBatch>('/'+id+'/cancel',{}),
  acknowledge:(id:string)=>request<{id:string}>('/'+id+'/acknowledge',{}),
  reuse:(batchId:string,jobId:string,resourceId:string)=>request<VideoDownloadBatch>('/'+batchId+'/jobs/'+jobId+'/reuse',{resourceId,originalConfirmed:true,rightsConfirmed:true}),
  upload:async(batchId:string,jobId:string,file:File,onUploaded?:()=>void)=>{
   if(!file.size||file.size>250*1024*1024)throw new Error('请选择 250MB 以内的有效视频文件');
   const prefix='/'+batchId+'/jobs/'+jobId;
   const signed=await request<{url:string;token:string}>(prefix+'/upload-url',{});
   try{
    const result=await fetchImpl(signed.url,{method:'PUT',headers:{'Content-Type':'video/mp4'},body:file});
    if(!result.ok)throw await storageUploadError(result);
    onUploaded?.();
    return await request<VideoDownloadBatch>(prefix+'/complete',{token:signed.token});
   }catch(error){
    await request(prefix+'/upload-failed',{token:signed.token}).catch(()=>undefined);throw error;
   }
  },
 };
}
export const videoDownloadApi=createVideoDownloadApi();
