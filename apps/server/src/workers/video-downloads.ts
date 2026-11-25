import { claimDownloadJob, completeSharedDownload, failDownloadJob, ingestDownloadBuffer, readExistingSource } from '../modules/video-download-service.js';
import { downloadPublicVideo } from '../infrastructure/video-ingest.js';
import { downloadResolvedVideo } from '../infrastructure/video-resolver.js';
import { setVideoDownloadWorkerState, touchVideoDownloadWorker } from './video-download-state.js';
import { recordTaskFailure } from '../infrastructure/task-failure-logs.js';

export async function processNextDirectDownload(workspaceId?:string,downloaders={direct:downloadPublicVideo,resolve:downloadResolvedVideo}){
 const job=await claimDownloadJob('direct',workspaceId)??await claimDownloadJob('resolve',workspaceId); if(!job)return false;
 try{
  if(await completeSharedDownload(job))return true;
  const bytes=job.downloadUrl?await downloaders.direct(job.downloadUrl):job.sourceMetadata.assetId?await readExistingSource(job):job.mode==='resolve'?await downloaders.resolve(job.sourceUrl):await downloaders.direct(job.sourceUrl);
  await ingestDownloadBuffer(job,bytes);
 }catch(error){await failDownloadJob(job.id,job.leaseToken!,error instanceof Error?error.message:'原视频下载失败');}
 return true;
}
export function startVideoDownloadWorker(onError:(error:unknown)=>void,processNext=processNextDirectDownload){
 let stopped=false,pending:Promise<void>|undefined;
 setVideoDownloadWorkerState({state:'ready',detail:'\u540e\u53f0\u4e0b\u8f7d\u670d\u52a1\u5df2\u542f\u52a8\u3002',online:true,lastActivityAt:new Date().toISOString()});
 const tick=()=>{if(stopped||pending)return;touchVideoDownloadWorker();pending=(async()=>{try{await processNext();setVideoDownloadWorkerState({state:'ready',detail:'后台下载服务已启动。',online:true,lastActivityAt:new Date().toISOString()});}catch(error){setVideoDownloadWorkerState({state:'error',detail:'后台下载服务遇到错误，正在重试。',online:false,lastActivityAt:new Date().toISOString()});await recordTaskFailure({source:'worker:video-download',taskId:'download-poll',error,details:{stage:'poll'}});onError(error);}finally{pending=undefined;}})();};
 const timer=setInterval(()=>void tick(),2000);timer.unref();void tick();
 return async()=>{stopped=true;clearInterval(timer);await pending;setVideoDownloadWorkerState({state:'stopped',detail:'\u540e\u53f0\u4e0b\u8f7d\u670d\u52a1\u5df2\u505c\u6b62\u3002',online:false,lastActivityAt:new Date().toISOString()});};
}
