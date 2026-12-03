import {useQuery} from '@tanstack/react-query';
import {useEffect,useRef,useState} from 'react';
import {Download,RotateCcw} from 'lucide-react';
import {billingRequest} from '../../services/billing-api';
import {apiBaseUrl} from '../../services/api-config';
import type {FissionBatchItem} from '../../services/fission-batch-api';
import {saveExport} from '../../services/fission-export';
import {AppealEntry} from '../appeals/AppealEntry';

type Clip={assetId:string;variant:number;shot:number;url:string};
type ClipResult={taskId:string;status:string;clips:Clip[]};

export function FissionPartialClips({item,scope,disabled,onRetry}:{item:FissionBatchItem;scope:string;disabled:boolean;onRetry:()=>void}) {
  const controller=useRef<AbortController|null>(null);
  const [downloading,setDownloading]=useState<string|null>(null),[downloadError,setDownloadError]=useState('');
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function download(clip:Clip){
    if(controller.current)return;
    const abort=new AbortController();controller.current=abort;setDownloading(clip.assetId);setDownloadError('');
    const timer=window.setTimeout(()=>abort.abort(),120000);
    try{
      const response=await fetch(apiBaseUrl.replace(/\/$/,'')+clip.url,{credentials:'include',signal:abort.signal});
      if(!response.ok)throw new Error('片段下载失败（HTTP '+response.status+'），请刷新后重试');
      if(!response.headers.get('content-type')?.startsWith('video/'))throw new Error('下载返回的不是视频文件');
      const blob=await response.blob();
      if(!blob.size)throw new Error('片段文件为空');
      abort.signal.throwIfAborted();
      saveExport(blob,'素材'+(item.position+1)+'_版本'+clip.variant+'_镜头'+clip.shot+'.mp4');
    }catch(error){setDownloadError(abort.signal.aborted?'片段下载已取消或超时，请重试':error instanceof Error?error.message:'片段下载失败');}
    finally{window.clearTimeout(timer);controller.current=null;setDownloading(null);}
  }
  const tasks=item.tasks.filter(task=>task.stage==='generate');
  const taskIds=[...new Set(tasks.map(task=>task.id))].sort();
  const active=tasks.some(task=>['queued','running'].includes(task.status));
  const query=useQuery({queryKey:['fission-partial-clips',scope,item.id,taskIds,tasks.map(task=>task.status)],enabled:taskIds.length>0,
    queryFn:async()=>{
      const settled=await Promise.allSettled(taskIds.map(id=>billingRequest<ClipResult>('generation-tasks/'+encodeURIComponent(id)+'/clips')));
      const results=settled.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
      const errors=settled.flatMap(result=>result.status==='rejected'?[result.reason instanceof Error?result.reason.message:'片段读取失败']:[]);
      if(!results.length&&errors.length)throw new Error(errors.join('；'));
      return {results,errors};
    },
    refetchInterval:active?5000:false,retry:false});
  // Retries can point to the same paid asset through different task IDs.
  const clips=[...new Map((query.data?.results??[]).flatMap(result=>result.clips).map(clip=>[clip.assetId,clip])).values()];
  const failed=tasks.some(task=>task.status==='failed');
  const durationReview=tasks.some(task=>task.status==='failed'&&task.errorCode==='ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED');
  const processingFailure=tasks.some(task=>task.status==='failed'&&task.errorCode?.startsWith('ORIGINAL_NATIVE_'));
  if(!taskIds.length)return null;
  return <section className="batch-partial-clips" aria-label="已生成片段">
    <header><h3>素材 {item.position+1} · 已生成片段（未合成）{clips.length?' · '+clips.length:''}</h3>
      {failed&&!durationReview&&<button type="button" className="btn outline small" disabled={disabled||active} onClick={onRetry}><RotateCcw size={16}/>{processingFailure?'查看继续处理方案':'重试失败部分'}</button>}
    </header>
    {durationReview&&<p role="status">时长待核对，已保留生成片段。请先预览或下载核对，未自动重新生成或裁剪。</p>}
    {tasks.filter(task=>task.status==='failed').map(task=><AppealEntry key={task.id} taskId={task.id}/>)}
    {query.isPending&&<p role="status">正在读取已生成片段…</p>}
    {downloadError&&<p role="alert">{downloadError}</p>}
    {query.isError&&<p role="alert">片段读取失败：{query.error.message}<button type="button" className="btn outline small" onClick={()=>void query.refetch()}>重新读取</button></p>}
    {Boolean(query.data?.errors.length)&&<p role="alert">部分任务片段读取失败，已读取的片段仍可下载。<button type="button" className="btn outline small" onClick={()=>void query.refetch()}>重新读取</button></p>}
    {!query.isPending&&!query.isError&&!clips.length&&<p>暂无已保存的成功片段</p>}
    <div className="batch-partial-grid">{clips.map(clip=><article key={clip.assetId}>
      <video controls playsInline preload="none" src={apiBaseUrl.replace(/\/$/,'')+clip.url} aria-label={'第 '+clip.variant+' 版 · 镜头 '+clip.shot}/>
      <footer><span>第 {clip.variant} 版 · 镜头 {clip.shot}</span><button type="button" className="btn outline small" disabled={Boolean(downloading)} onClick={()=>void download(clip)}><Download size={16}/>{downloading===clip.assetId?'下载中…':'下载片段'}</button></footer>
    </article>)}</div>
  </section>;
}
