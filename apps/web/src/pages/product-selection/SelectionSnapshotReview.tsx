import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { resourceCenterApi, resourceMediaUrl, type SnapshotDetail } from '../../services/resource-center-api';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { watchSnapshotArchive } from '../../app/useSnapshotArchiveNotifications';

const labels={pending:'图片归档中',ready:'图片已归档',failed:'图片归档失败',missing:'保存时无有效主图'};
export function SelectionSnapshotReview({id,scope='',initialReady=0,watch=false,onSelect,onApply}: {
  id:string;scope?:string;initialReady?:number;watch?:boolean;onSelect(ids:string[]):void;onApply?(ids:string[]):void;
}) {
  const platform=useOptionalPlatformState();
  const notify=useRef(platform?.notify);notify.current=platform?.notify;
  const [detail,setDetail]=useState<SnapshotDetail|null>(null),[error,setError]=useFailureState('选品快照', true);
  const [revision,setRevision]=useState(0),[retrying,setRetrying]=useState(false);
  const announced=useRef(initialReady),alive=useRef(true),retryController=useRef<AbortController|null>(null);
  const watchRetry=useRef(false);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;retryController.current?.abort();};},[]);
  useEffect(()=>{
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
    const read=async()=>{
      try {
        const result=await resourceCenterApi.snapshot(id,controller.signal);
        if (controller.signal.aborted) return;
        setDetail(result);setError('');
        const ready=result.items.filter(item=>item.archiveStatus==='ready').length;
        if ((watch || watchRetry.current) && ready>announced.current) {
          notify.current?.(String(ready-announced.current)+' 张快照图片已保存到资源中心',{duration:3500});
          announced.current=ready;
        }
        if (result.items.some(item=>item.archiveStatus==='pending')) timer=setTimeout(()=>void read(),3000);
      } catch {
        if (!controller.signal.aborted) setError('快照详情暂时无法读取，请重试');
      }
    };
    void read();return()=>{controller.abort();clearTimeout(timer);};
  },[id,revision,watch]);
  const retry=async()=>{
    if (retrying) return;setRetrying(true);
    const controller=new AbortController();retryController.current=controller;
    try {
      await resourceCenterApi.retrySnapshotImages(id,controller.signal);
      if(alive.current && !controller.signal.aborted) {
        announced.current=detail?.items.filter(item=>item.archiveStatus==='ready').length??0;
        watchRetry.current=!watchSnapshotArchive({id,scope,ready:announced.current});setRevision(value=>value+1);
      }
    }
    catch {if(alive.current)setError('图片重试提交失败，请稍后重试');}
    finally {if(alive.current)setRetrying(false);}
  };
  return <section className="snapshot-review" aria-label="快照详情">
    <div className="section-heading"><h3>{detail?.name??'选品快照'}</h3><button className="icon-btn" aria-label="刷新快照" title="刷新快照" onClick={()=>setRevision(value=>value+1)}><RefreshCw size={16}/></button></div>
    {error && <p role="alert" className="rc-error">{error}</p>}
    {!detail && !error && <p role="status">正在读取快照</p>}
    {detail && <>
      <p>{detail.sourcePeriod??'未指定周期'} · {detail.productIds.length} 个商品 · {new Date(detail.createdAt).toLocaleString('zh-CN',{hour12:false})}</p>
      {!detail.items.length && <p>历史快照未固化当时商品资料与原图，尚未补录。</p>}
      <div className="snapshot-review-items">{detail.items.map(item=><article key={item.id}>
        {item.archiveStatus==='ready' && item.imageAssetId && <img loading="lazy" alt={item.productSnapshot.title} src={resourceMediaUrl('/api/v1/assets/'+item.imageAssetId+'/content')}/>}
        <strong>{item.productSnapshot.title}</strong><span>{labels[item.archiveStatus]}{item.historicalBackfill?' · 历史补录当前资料':''}</span>
        {item.archiveError && <small>{item.archiveError}</small>}
      </article>)}</div>
      <div className="inline-actions"><button className="btn outline" onClick={()=>onSelect(detail.productIds)}>恢复快照选择</button>{onApply && <button className="btn primary" onClick={()=>onApply(detail.productIds)}>进入素材推荐</button>}
      {detail.items.some(item=>item.archiveStatus==='failed') && <button className="btn outline" disabled={retrying} onClick={()=>void retry()}><RefreshCw size={16}/>{retrying?'提交中':'重试失败图片'}</button>}</div>
    </>}
  </section>;
}
