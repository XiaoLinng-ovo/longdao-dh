import { useFailureState } from '../../app/useFailureFeedback';
import { isCancelled } from '../../app/failure-message';
import { OperationProgress } from '../../components/OperationProgress';
import { LoadingProgress } from '../../components/LoadingProgress';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Download, Play, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { videoDownloadApi, type VideoDownloadBatch, type VideoDownloadJob, type DownloadStatus, type VideoDownloadPurpose, type VideoDownloadHistory } from '../../services/video-download-api';

import { storageFailureMessage } from '../../services/storage-upload-error';
import { downloadBatchState } from '../../services/video-download-state';
import { ResourcePickerButton } from '../../components/ResourcePickerButton';
function trapDialogFocus(event: KeyboardEvent<HTMLElement>) {
 if(event.key!=='Tab')return;
 const elements=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), summary, [tabindex="0"]'))
  .filter(element=>!element.closest('[hidden]')&&(!element.closest('details:not([open])')||element.tagName==='SUMMARY'));
 const first=elements[0],last=elements[elements.length-1];
 if(!first){event.preventDefault();event.currentTarget.focus();return;}
 if(event.shiftKey&&(document.activeElement===first||document.activeElement===event.currentTarget)){event.preventDefault();last.focus();}
 else if(!event.shiftKey&&(document.activeElement===last||document.activeElement===event.currentTarget)){event.preventDefault();first.focus();}
}
const labels:Record<DownloadStatus,string>={queued:'等待后台领取任务',awaiting_rpa:'等待专用浏览器领取任务',downloading:'正在下载原视频',uploading:'正在上传文件',verifying:'正在校验完整性与可读性',succeeded:'原视频已入库',failed:'素材准备失败',cancelled:'已取消'};
function jobLabel(job:VideoDownloadJob){
 if(job.status==='succeeded'&&job.preparationMethod==='shared_reference')return '公共视频已关联，可直接使用';
 if(job.status==='succeeded'&&job.preparationMethod==='workspace_existing')return '复用本空间素材，可直接使用';
 return labels[job.status];
}
const LONG_WAIT_MS=120000;
function formatHeartbeat(value:string|null|undefined,now:number){
 if(!value)return '暂无心跳';
 const timestamp=Date.parse(value);
 if(!Number.isFinite(timestamp))return '心跳时间未知';
 const seconds=Math.max(0,Math.floor((now-timestamp)/1000));
 if(seconds<60)return seconds+' 秒前';
 return Math.floor(seconds/60)+' 分钟前';
}
type Options={enabled:boolean;onReady:(batch:VideoDownloadBatch)=>void;onCancel?:(batch:VideoDownloadBatch)=>void};
export function useVideoDownloadFlow({enabled,onReady,onCancel}:Options){
 const [batch,setBatch]=useState<VideoDownloadBatch|null>(null);
 const [error,setError]=useFailureState('视频下载', true);const [busy,setBusy]=useState(false);const [restoring,setRestoring]=useState(enabled);
 const [waitingTooLong,setWaitingTooLong]=useState(false);
 const [visible,setVisible]=useState(false);
 const [pollRevision,setPollRevision]=useState(0);
 const onReadyRef=useRef(onReady);onReadyRef.current=onReady;
 const onCancelRef=useRef(onCancel);onCancelRef.current=onCancel;
 const entered=useRef<string|null>(null);
 const interacted=useRef(false);
 const requestRef=useRef<{key:string;selection:string}|null>(null);
 const operationRef=useRef(false);
 const revisionRef=useRef(0);
 useEffect(()=>{
  if(!enabled)return;
  let alive=true;
  const revision=revisionRef.current;
  void videoDownloadApi.active().then(value=>{if(alive&&revisionRef.current===revision)setBatch(value);}).catch(reason=>{if(alive&&revisionRef.current===revision)setError(reason);}).finally(()=>{if(alive)setRestoring(false);});
  return()=>{alive=false;};
 },[enabled]);
 useEffect(()=>{
  setWaitingTooLong(false);
  if(!batch||batch.pausedAt||batch.ready||batch.jobs.every(j=>['cancelled','succeeded','failed'].includes(j.status)))return;
  let alive=true,failures=0;const deadline=Date.now()+2*60*60*1000;
  let timer:ReturnType<typeof setTimeout>;let warningTimer:ReturnType<typeof setTimeout>;
  setWaitingTooLong(false);
  const poll=async()=>{
   const revision=revisionRef.current;
   try{const value=await videoDownloadApi.get(batch.id);if(alive&&!operationRef.current&&revisionRef.current===revision){failures=0;setBatch(value);setError('');}}
   catch(reason){if(alive&&!operationRef.current&&revisionRef.current===revision&&!isCancelled(reason)){
    failures++;if(failures===1)setError(reason);
    if(failures===10)setError('读取下载进度连续失败，已停止自动查询；任务仍保留，可重新打开后继续检查');
   }}
   finally{if(alive&&failures<10&&Date.now()<deadline)timer=setTimeout(()=>void poll(),2000);else if(alive&&failures<10)setError('下载进度自动查询已结束，任务仍保留，可重新打开后继续检查');}
  };
  timer=setTimeout(()=>void poll(),1500);
  warningTimer=setTimeout(()=>{if(alive)setWaitingTooLong(true);},LONG_WAIT_MS);
  return()=>{alive=false;clearTimeout(timer);clearTimeout(warningTimer);};
 },[pollRevision,batch?.id,batch?.ready,batch?.pausedAt,batch?.jobs.map(j=>`${j.id}:${j.status}:${j.attempts}:${j.error??''}`).join('|')]);
 useEffect(()=>{
  if(busy||!interacted.current||!batch?.ready||entered.current===batch.id)return;
  entered.current=batch.id;
  let alive=true;
  void videoDownloadApi.acknowledge(batch.id).catch(()=>undefined).finally(()=>{if(alive)onReadyRef.current(batch);});
  return()=>{alive=false;};
 },[batch?.id,batch?.ready,busy]);
 const act=async(operation:()=>Promise<VideoDownloadBatch|null>,propagate=false)=>{
  if(operationRef.current){if(propagate)throw new Error('下载操作正在处理中，请稍后重试');return;}operationRef.current=true;interacted.current=true;revisionRef.current++;setVisible(true);setBusy(true);setError('');
  try{setBatch(await operation());}catch(reason){setError(reason);if(propagate)throw reason;}
  finally{operationRef.current=false;setBusy(false);}
 };
 const start=(sourceIds:string[],productIds:string[],purpose:VideoDownloadPurpose='selection')=>{
  if(downloadBatchState(batch)==='active'){interacted.current=true;setVisible(true);return Promise.resolve();}
  return act(async()=>{
  const selection=JSON.stringify({sourceIds:[...new Set(sourceIds)].sort(),productIds:[...new Set(productIds)].sort(),purpose});
  if(requestRef.current?.selection!==selection)requestRef.current={selection,key:crypto.randomUUID()};
  const value=await (purpose==='selection'
    ? videoDownloadApi.create(sourceIds,productIds,requestRef.current!.key)
    : videoDownloadApi.create(sourceIds,productIds,requestRef.current!.key,purpose));
  requestRef.current=null;
  return value;
  });
 };
 return {batch,error,busy,restoring,visible,waitingTooLong,show:()=>{setVisible(true);setPollRevision(value=>value+1);},hide:()=>setVisible(false),start,retry:(jobId:string)=>act(()=>videoDownloadApi.retry(batch!.id,jobId)),
  resume:()=>act(async()=>{const value=await videoDownloadApi.resume(batch!.id);entered.current=null;return value;}),
  openBrowserLogin:()=>act(()=>videoDownloadApi.openBrowserLogin(batch!.id)),
  continueAfterBrowserLogin:()=>act(()=>videoDownloadApi.continueAfterBrowserLogin(batch!.id)),
 startBrowserAgent:()=>act(()=>videoDownloadApi.startBrowserAgent(batch!.id)),
  upload:(jobId:string,file:File)=>act(()=>videoDownloadApi.upload(batch!.id,jobId,file)),
  reuse:(jobId:string,resourceId:string)=>act(()=>videoDownloadApi.reuse(batch!.id,jobId,resourceId),true),
  supplyUrl:(jobId:string,url:string)=>act(()=>videoDownloadApi.supplyUrl(batch!.id,jobId,url)),
  inspect:(id:string)=>{
   if(downloadBatchState(batch)==='active'){setVisible(true);return Promise.resolve();}
   return act(async()=>{const value=await videoDownloadApi.get(id);entered.current=value.id;requestRef.current=null;return value;});
  },
  cancel:()=>{const cancelled=batch!;return act(async()=>{await videoDownloadApi.cancel(cancelled.id);requestRef.current=null;setVisible(false);onCancelRef.current?.(cancelled);return null;});}};
}
export type VideoDownloadFlow=ReturnType<typeof useVideoDownloadFlow>;
export function VideoDownloadPanel({flow}:{flow:VideoDownloadFlow}){
 const {batch,error,busy,waitingTooLong}=flow;
 const paused=downloadBatchState(batch)==='paused';
 const panelRef=useRef<HTMLElement>(null);
 const returnFocusRef=useRef<HTMLElement|null>(null);
 const [dismissedLoginIssue,setDismissedLoginIssue]=useState('');
 const [clock,setClock]=useState(Date.now());
 const [history,setHistory]=useState<VideoDownloadHistory[]|null>(null);
 const [historyLoading,setHistoryLoading]=useState(false);
 const [historyError,setHistoryError]=useFailureState('视频下载', true);
 const historyRevision=useRef(0);
 useEffect(()=>()=>{historyRevision.current++;},[]);
 const loadHistory=async()=>{
  const revision=++historyRevision.current;
  setHistoryLoading(true);setHistoryError('');
  try{const items=await videoDownloadApi.history();if(revision===historyRevision.current)setHistory(items);}
  catch(reason){if(revision===historyRevision.current)setHistoryError(reason instanceof Error?reason.message:'读取历史下载任务失败');}
  finally{if(revision===historyRevision.current)setHistoryLoading(false);}
 };
 const hasContent=Boolean(batch||error||busy||flow.visible);
 const heartbeatAge=batch?.browserAgent?.lastHeartbeatAt?Date.parse(batch.browserAgent.lastHeartbeatAt):NaN;
 const heartbeatStale=batch?.browserAgent?.online&&Number.isFinite(heartbeatAge)&&clock-heartbeatAge>30000;
 const browserOnline=Boolean(batch?.browserAgent?.online&&!heartbeatStale);
 const browserLoginJobs=batch?.jobs.filter(job=>job.mode==='browser'&&Boolean(job.error&&/登录态已失效|需要重新登录抖音|需要登录后继续|请先登录|扫码登录|login required|sign in/i.test(job.error)))??[];
 const loginIssueKey=batch&&(
  browserLoginJobs.length
   ?batch.id+':'+browserLoginJobs.map(job=>job.id+':'+job.error).join('|')
   :batch.browserAgent?.state==='login_required'&&batch.jobs.some(job=>job.mode==='browser'&&!['succeeded','cancelled'].includes(job.status))
    ?batch.id+':login-required'
    :''
 );
 const showLoginNotice=Boolean(flow.visible&&!paused&&browserOnline&&loginIssueKey&&dismissedLoginIssue!==loginIssueKey);
 useEffect(()=>{
  if(!flow.visible||!hasContent)return;
  const previous=returnFocusRef.current??document.activeElement;
  const overflow=document.body.style.overflow;
  document.body.style.overflow='hidden';
  (document.querySelector<HTMLElement>('.browser-login-dialog')??panelRef.current)?.focus();
  return()=>{document.body.style.overflow=overflow;if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
 },[flow.visible,hasContent]);
 useEffect(()=>{
  if(!flow.visible||showLoginNotice)return;
  const handleEscape=(event:globalThis.KeyboardEvent)=>{
   if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();flow.hide();}
  };
  document.addEventListener('keydown',handleEscape);
  return()=>document.removeEventListener('keydown',handleEscape);
 },[flow.visible,showLoginNotice,flow.hide]);
 useEffect(()=>{
  if(!batch||batch.ready)return;
  const timer=window.setInterval(()=>setClock(Date.now()),1000);
  return()=>window.clearInterval(timer);
 },[batch?.id,batch?.ready]);
 const count=batch?.jobs.filter(j=>j.status==='succeeded').length??0;
 const failedCount=batch?.jobs.filter(j=>j.status==='failed').length??0;
 const waitingCount=batch?.jobs.filter(j=>j.status==='queued'||j.status==='awaiting_rpa').length??0;
 const activeCount=batch?.jobs.filter(j=>j.status==='downloading'||j.status==='uploading'||j.status==='verifying').length??0;
 const allTerminal=Boolean(batch?.jobs.length&&batch.jobs.every(j=>['succeeded','failed','cancelled'].includes(j.status)));
 const aggregateProgress=batch?.jobs.length&&(count>0||allTerminal)?count/batch.jobs.length*100:null;
 const batchSummary=batch?(paused?'已暂停，待确认 · 已就绪 '+count+' / '+batch.jobs.length+' 条':'已就绪 '+count+' / '+batch.jobs.length+' 条 · 处理中 '+activeCount+' · 等待 '+waitingCount+' · 失败 '+failedCount):'';
 const browserJobsWaiting=Boolean(batch?.jobs.some(job=>job.mode==='browser'&&job.status==='awaiting_rpa'));
 const needsBrowser=Boolean(batch?.jobs.some(job=>job.mode==='browser'&&!['succeeded','cancelled'].includes(job.status)));
 const loginNotice=showLoginNotice&&batch?<BrowserLoginNotice busy={busy} detail={browserOnline?batch.browserAgent?.detail:undefined} onOpen={()=>void flow.openBrowserLogin()} onContinue={()=>void flow.continueAfterBrowserLogin()} onDismiss={()=>setDismissedLoginIssue(loginIssueKey??'')}/>:null;
 const toggle=<button type="button" hidden={flow.visible} className="btn primary download-task-toggle" onClick={event=>{returnFocusRef.current=event.currentTarget;flow.show();}}><Download size={16} aria-hidden="true"/>查看下载任务{batch?' '+count+' / '+batch.jobs.length:''}</button>;
 if(!flow.visible)return <>{toggle}{loginNotice}</>;
 return <>{toggle}{createPortal(<div className="download-panel-backdrop" data-testid="video.download.backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)flow.hide();}}><section ref={panelRef} tabIndex={-1} className="download-panel" role="dialog" aria-modal="true" aria-label="原视频下载任务" data-testid="video.download.panel" onKeyDown={event=>{if(event.key==='Escape')flow.hide();trapDialogFocus(event);}}>
  <div className="download-panel-heading"><div><h3>{batch?.purpose==='bulk'?'批量准备原视频':'准备素材并进入裂变'}</h3><span role="status">{busy&&!batch?'正在准备素材…':batch?batchSummary:error?'创建任务失败，请检查下方原因后重试。':'暂无当前素材任务'}</span></div>
   <button type="button" className="icon-button" onClick={flow.hide} aria-label="收起下载任务" title="收起下载任务"><X size={18}/></button>
  </div>
  <OperationProgress active={busy} title="正在准备视频素材" />
  <button type="button" className="btn outline small" disabled={historyLoading||busy} onClick={()=>void loadHistory()}>{historyLoading?'正在读取历史任务…':'历史下载任务'}</button>
  {historyError&&<p className="form-error" role="alert">{historyError}</p>}
  {history&&<ul className="download-history" aria-label="最近 20 个下载批次">{history.length?history.map(item=><li key={item.id}><div><strong>{item.purpose==='bulk'?'批量入库':'选中素材入库'} · {new Date(item.createdAt).toLocaleString('zh-CN')}</strong><span>已入库 {item.succeeded}/{item.total} · {item.pausedAt?'已暂停，待确认':'执行中 '+item.active} · 失败 {item.failed}</span></div><button type="button" className="btn outline small" disabled={busy||downloadBatchState(batch)==='active'} onClick={()=>void flow.inspect(item.id)}>查看该批次</button></li>):<li>暂无历史下载任务</li>}</ul>}
  {error&&<p className="form-error" role="alert">{error}</p>}
  {waitingTooLong&&!paused&&batch&&<p className="form-error" role="alert">{!needsBrowser?'素材准备已超过 2 分钟，请查看单条状态或重试。':browserOnline?'已等待超过 2 分钟：专用浏览器在线，但尚未完成当前任务。可查看下方单条状态、心跳或补传原视频。':'已等待超过 2 分钟：专用浏览器当前未连接，可启动执行器继续或补传原视频。'}</p>}
  {batch&&<div data-testid="video.download.batch-progress"><LoadingProgress value={paused?count/batch.jobs.length*100:aggregateProgress} label="视频完成并入库进度" active={!paused&&waitingCount+activeCount>0} /></div>}
  {paused&&<button type="button" className="btn primary small" disabled={busy} onClick={()=>void flow.resume()}><Play size={16} aria-hidden="true"/>继续本批任务</button>}
  {batch?.ready&&<button type="button" className="btn primary small" disabled={busy} onClick={()=>void flow.resume()}><Play size={16} aria-hidden="true"/>使用已就绪素材</button>}
  {needsBrowser&&batch?.browserAgent&&<div className="download-agent-status" role="status"><strong>专用浏览器：{browserOnline?'在线':'未连接'}</strong><p>{browserOnline?batch.browserAgent.detail:'上次暂停原因：'+batch.browserAgent.detail}</p><small>最近心跳：{formatHeartbeat(batch.browserAgent.lastHeartbeatAt,clock)}{heartbeatStale?'（超过 30 秒未更新，已按离线显示）':''}</small></div>}
  {browserJobsWaiting&&!paused&&!browserOnline&&!showLoginNotice&&<button type="button" className="btn outline small" disabled={busy} onClick={()=>void flow.startBrowserAgent()}>启动专用浏览器并继续</button>}
  {batch&&<button type="button" className="btn outline small" disabled={busy} onClick={()=>void flow.cancel()}>取消本批任务</button>}
  <ul className="download-job-list">{batch?.jobs.map(job=><li key={job.id}>
   <div><strong>{job.title}</strong><span role="status">{paused&&!['succeeded','cancelled'].includes(job.status)?'已暂停，待确认':jobLabel(job)}{job.preparationMethod==='shared_reference'?' · 未重复上传':' · 已尝试 '+job.attempts+' 次'}</span>{job.error&&<p className="form-error">{paused?'上次暂停原因：':''}{storageFailureMessage(job.error)}</p>}</div>
   <div className="download-job-actions">{job.sourceUrl&&<a className="btn outline small" href={job.sourceUrl} target="_blank" rel="noopener noreferrer">打开原视频</a>}
    {job.status==='failed'&&<button type="button" className="btn outline small" disabled={busy||paused} onClick={()=>void flow.retry(job.id)}>重试</button>}
    {['failed','queued','awaiting_rpa'].includes(job.status)&&<label className="btn outline small">补传原视频<input type="file" accept="video/*,.mp4,.mov,.webm,.m4v" aria-label={'补传原视频：'+job.title} disabled={busy||paused} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void flow.upload(job.id,file);}}/></label>}
    {['failed','queued','awaiting_rpa'].includes(job.status)&&<ResourcePickerButton purpose="original-video" contextKey={`${batch?.id}:${job.id}`} originalTitle={job.title} disabled={busy||paused} onSelect={async(items,signal)=>{
      signal.throwIfAborted(); await flow.reuse(job.id,items[0].resourceId);
    }}/>}
   </div>
   {['failed','queued','awaiting_rpa'].includes(job.status)&&<DownloadUrlForm key={job.id} job={job} busy={busy||paused} onSubmit={url=>void flow.supplyUrl(job.id,url)}/>}
  </li>)}</ul>
 </section></div>,document.body)}{loginNotice}</>;
}
function BrowserLoginNotice({busy,detail,onOpen,onContinue,onDismiss}:{busy:boolean;detail?:string;onOpen:()=>void;onContinue:()=>void;onDismiss:()=>void}){
 const dialogRef=useRef<HTMLElement>(null);
 useEffect(()=>{
  const current=document.activeElement;
  const previous=current instanceof HTMLElement&&current.closest('.download-panel')?current:document.querySelector<HTMLElement>('.download-panel');
  dialogRef.current?.focus();
  return()=>{if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
 },[]);
 return createPortal(<div className="browser-login-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onDismiss();}}><section ref={dialogRef} tabIndex={-1} className="browser-login-dialog" role="alertdialog" aria-modal="true" aria-labelledby="browser-login-title" aria-describedby="browser-login-detail" onKeyDown={event=>{if(event.key==='Escape')onDismiss();trapDialogFocus(event);}}>
  <h3 id="browser-login-title">需要登录抖音后才能继续下载</h3>
  <p id="browser-login-detail">请在系统打开的专用 Edge 中完成抖音登录，返回此处后继续当前任务。已完成或等待中的任务不会重新下载。</p>
  {detail&&<p className="browser-login-status" role="status">专用浏览器：{detail}</p>}
  <div className="browser-login-actions"><button type="button" className="btn outline" disabled={busy} onClick={onOpen}>打开专用浏览器登录</button><button type="button" className="btn primary" disabled={busy} onClick={onContinue}>登录完成，继续下载</button><button type="button" className="btn text" disabled={busy} onClick={onDismiss}>稍后处理</button></div>
 </section></div>,document.body);
}
function DownloadUrlForm({job,busy,onSubmit}:{job:VideoDownloadJob;busy:boolean;onSubmit:(url:string)=>void}) {
 const [url,setUrl]=useState('');
 return <details className="download-url-details"><summary>补充视频直链</summary><form className="download-url-form" onSubmit={event=>{event.preventDefault();if(url.trim())onSubmit(url.trim());}}>
  <input type="url" required maxLength={8192} value={url} onChange={event=>setUrl(event.target.value)} aria-label={'视频文件直链：'+job.title} placeholder="https://…/video.mp4" disabled={busy}/>
  <button className="btn outline small" type="submit" disabled={busy||!url.trim()}>使用直链下载</button>
 </form></details>;
}
