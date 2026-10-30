import { OperationProgress } from '../../components/OperationProgress';
import { LoadingProgress } from '../../components/LoadingProgress';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { videoDownloadApi, type VideoDownloadBatch, type VideoDownloadJob, type DownloadStatus } from '../../services/video-download-api';

const labels:Record<DownloadStatus,string>={queued:'等待后台处理',awaiting_rpa:'等待后台处理',downloading:'正在下载原视频',uploading:'正在上传文件',verifying:'正在校验完整性与可读性',succeeded:'原视频已入库',failed:'需要补充原视频',cancelled:'已取消'};
const LONG_WAIT_MS=120000;
type Options={enabled:boolean;onReady:(batch:VideoDownloadBatch)=>void};
export function useVideoDownloadFlow({enabled,onReady}:Options){
 const [batch,setBatch]=useState<VideoDownloadBatch|null>(null);
 const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [restoring,setRestoring]=useState(enabled);
 const [waitingTooLong,setWaitingTooLong]=useState(false);
 const [visible,setVisible]=useState(false);
 const onReadyRef=useRef(onReady);onReadyRef.current=onReady;
 const entered=useRef<string|null>(null);
 const requestRef=useRef<{key:string;selection:string}|null>(null);
 const operationRef=useRef(false);
 const revisionRef=useRef(0);
 useEffect(()=>{
  if(!enabled)return;
  let alive=true;
  const revision=revisionRef.current;
  void videoDownloadApi.active().then(value=>{if(alive&&revisionRef.current===revision){setBatch(value);if(value)setVisible(true);}}).catch(reason=>{if(alive&&revisionRef.current===revision){setError(reason instanceof Error?reason.message:'恢复下载任务失败');setVisible(true);}}).finally(()=>{if(alive)setRestoring(false);});
  return()=>{alive=false;};
 },[enabled]);
 useEffect(()=>{
  if(!batch||batch.ready||batch.jobs.every(j=>['cancelled','succeeded','failed'].includes(j.status)))return;
  let alive=true;let timer:ReturnType<typeof setTimeout>;let warningTimer:ReturnType<typeof setTimeout>;
  setWaitingTooLong(false);
  const poll=async()=>{
   const revision=revisionRef.current;
   try{const value=await videoDownloadApi.get(batch.id);if(alive&&!operationRef.current&&revisionRef.current===revision){setBatch(value);setError('');}}
   catch(reason){if(alive&&!operationRef.current&&revisionRef.current===revision)setError(reason instanceof Error?reason.message:'读取进度失败，将自动重试');}
   finally{if(alive)timer=setTimeout(()=>void poll(),2000);}
  };
  timer=setTimeout(()=>void poll(),1500);
  warningTimer=setTimeout(()=>{if(alive)setWaitingTooLong(true);},LONG_WAIT_MS);
  return()=>{alive=false;clearTimeout(timer);clearTimeout(warningTimer);};
 },[batch?.id,batch?.ready,batch?.jobs.map(j=>`${j.id}:${j.status}:${j.attempts}:${j.error??''}`).join('|')]);
 useEffect(()=>{
  if(!batch?.ready||entered.current===batch.id)return;
  entered.current=batch.id;
  onReadyRef.current(batch);
  void videoDownloadApi.acknowledge(batch.id).catch(()=>undefined);
 },[batch]);
 const act=async(operation:()=>Promise<VideoDownloadBatch|null>)=>{
  if(operationRef.current)return;operationRef.current=true;revisionRef.current++;setVisible(true);setBusy(true);setError('');
  try{setBatch(await operation());}catch(reason){setError(reason instanceof Error?reason.message:'下载操作失败');}
  finally{operationRef.current=false;setBusy(false);}
 };
 const start=(sourceIds:string[],productIds:string[])=>act(async()=>{
  const selection=JSON.stringify({sourceIds,productIds});
  if(requestRef.current?.selection!==selection)requestRef.current={selection,key:crypto.randomUUID()};
  return videoDownloadApi.create(sourceIds,productIds,requestRef.current!.key);
 });
 return {batch,error,busy,restoring,visible,waitingTooLong,show:()=>setVisible(true),hide:()=>setVisible(false),start,retry:(jobId:string)=>act(()=>videoDownloadApi.retry(batch!.id,jobId)),
  upload:(jobId:string,file:File)=>act(()=>videoDownloadApi.upload(batch!.id,jobId,file)),
  supplyUrl:(jobId:string,url:string)=>act(()=>videoDownloadApi.supplyUrl(batch!.id,jobId,url)),
  cancel:()=>act(async()=>{await videoDownloadApi.cancel(batch!.id);requestRef.current=null;return null;})};
}
export type VideoDownloadFlow=ReturnType<typeof useVideoDownloadFlow>;
export function VideoDownloadPanel({flow}:{flow:VideoDownloadFlow}){
 const {batch,error,busy,waitingTooLong}=flow;
 const panelRef=useRef<HTMLElement>(null);
 const hasContent=Boolean(batch||error||busy);
 useEffect(()=>{
  if(!flow.visible||!hasContent)return;
  const previous=document.activeElement;
  panelRef.current?.focus();
  return()=>{if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
 },[flow.visible,hasContent]);
 if(!hasContent)return null;
 const count=batch?.jobs.filter(j=>j.status==='succeeded').length??0;
 if(!flow.visible)return createPortal(<button type="button" className="btn primary download-task-toggle" onClick={flow.show}>查看下载任务{batch?' '+count+' / '+batch.jobs.length:''}</button>,document.body);
 return createPortal(<section ref={panelRef} tabIndex={-1} className="download-panel" role="dialog" aria-modal="false" aria-label="原视频下载任务" data-testid="video.download.panel" onKeyDown={event=>{if(event.key==='Escape')flow.hide();}}>
  <div className="download-panel-heading"><div><h3>下载原视频并进入裂变</h3><span role="status">{busy&&!batch?'正在创建下载任务…':batch?'已入库 '+count+' / '+batch.jobs.length+' 条':'创建任务失败，请检查下方原因后重试。'}</span></div>
   <button type="button" className="icon-button" onClick={flow.hide} aria-label="收起下载任务" title="收起下载任务">×</button>
  </div>
  <OperationProgress active={busy} title="正在提交视频下载与入库操作" />
  {error&&<p className="form-error" role="alert">{error}</p>}
  {waitingTooLong&&batch&&<p className="form-error" role="alert">后台下载长时间没有进展，请重试，或使用“补传原视频 / 补充视频直链”继续。任务仍会在后台轮询。</p>}
  {batch&&<LoadingProgress value={batch.jobs.length ? count / batch.jobs.length * 100 : null} label="视频入库进度" active={batch.jobs.some(job => ['downloading', 'verifying', 'uploading'].includes(job.status))} />}
  {batch&&<button type="button" className="btn outline small" disabled={busy} onClick={()=>void flow.cancel()}>取消本批任务</button>}
  <ul className="download-job-list">{batch?.jobs.map(job=><li key={job.id}>
   <div><strong>{job.title}</strong><span role="status">{job.status==='downloading'&&job.mode==='resolve'?'正在后台解析并下载原视频':labels[job.status]}</span>{job.error&&<p className="form-error">{job.error}</p>}</div>
   <div className="download-job-actions">{job.sourceUrl&&<a className="btn outline small" href={job.sourceUrl} target="_blank" rel="noopener noreferrer">打开原视频</a>}
    {job.status==='failed'&&<button type="button" className="btn outline small" disabled={busy} onClick={()=>void flow.retry(job.id)}>重试</button>}
    {['failed','queued','awaiting_rpa'].includes(job.status)&&<label className="btn outline small">补传原视频<input type="file" accept="video/*,.mp4,.mov,.webm,.m4v" aria-label={'补传原视频：'+job.title} disabled={busy} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void flow.upload(job.id,file);}}/></label>}
   </div>
   {['failed','queued','awaiting_rpa'].includes(job.status)&&<DownloadUrlForm key={job.id} job={job} busy={busy} onSubmit={url=>void flow.supplyUrl(job.id,url)}/>}
  </li>)}</ul>
 </section>,document.body);
}
function DownloadUrlForm({job,busy,onSubmit}:{job:VideoDownloadJob;busy:boolean;onSubmit:(url:string)=>void}) {
 const [url,setUrl]=useState('');
 return <details className="download-url-details"><summary>补充视频直链</summary><form className="download-url-form" onSubmit={event=>{event.preventDefault();if(url.trim())onSubmit(url.trim());}}>
  <input type="url" required maxLength={8192} value={url} onChange={event=>setUrl(event.target.value)} aria-label={'视频文件直链：'+job.title} placeholder="https://…/video.mp4" disabled={busy}/>
  <button className="btn outline small" type="submit" disabled={busy||!url.trim()}>使用直链下载</button>
 </form></details>;
}
