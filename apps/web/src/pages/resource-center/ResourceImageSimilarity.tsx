import { useFailureState } from '../../app/useFailureFeedback';
import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {ChevronDown,RefreshCw} from 'lucide-react';
import {resourceCenterApi,resourceCenterKey,resourceContentUrl} from '../../services/resource-center-api';
import {useOptionalPlatformState} from '../../app/usePlatformState';
import {ResourceDialog} from './ResourceDialog';
import {ResourceRetention, resourceExpiry, useResourceClock} from './ResourceRetention';

export function ResourceImageSimilarity({scope,canManage,onClose}:{scope:string;canManage:boolean;onClose():void}){
  const [threshold,setThreshold]=useState(24),[after,setAfter]=useState<string>(),[selected,setSelected]=useState<Set<string>>(new Set());
  const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useFailureState('整理相似图片');
  const lock=useRef(false),cache=useQueryClient(),platform=useOptionalPlatformState(),controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const result=useQuery({queryKey:[...resourceCenterKey,scope,'image-similarity',threshold,after],
    queryFn:({signal})=>resourceCenterApi.similar(threshold,after,signal)});
  const now=useResourceClock(Math.min(...(result.data?.pairs.flatMap(pair=>[pair.left,pair.right])??[])
    .filter(item=>item.expiresAt&&resourceExpiry(item)>Date.now()).map(resourceExpiry)));
  const hide=async()=>{
    if(lock.current||!selected.size)return;lock.current=true;setBusy(true);setError('');
    const abort=new AbortController();controller.current=abort;
    try{
      const response=await resourceCenterApi.manage([...selected],'hide',abort.signal);
      if(abort.signal.aborted)return;
      setSelected(new Set(response.failed.map(item=>item.id)));setConfirm(false);
      if(response.succeeded.length)platform?.notify(response.succeeded.length+' 项资源已移出，原文件仍保留',{duration:3500});
      if(response.failed.length)setError(response.failed.length+' 项来源已失效，未修改');
      await cache.invalidateQueries({queryKey:resourceCenterKey});
    }catch(cause){if(!abort.signal.aborted)setError(cause);}finally{lock.current=false;if(!abort.signal.aborted)setBusy(false);}
  };
  return <ResourceDialog title="相似图片" busy={busy} onClose={onClose}>
    <div className="rc-similarity-controls"><label>候选差异上限<input aria-label="候选差异上限" type="range" min={0} max={64} value={threshold}
      disabled={busy} onChange={event=>{setThreshold(Number(event.target.value));setAfter(undefined);setSelected(new Set());setConfirm(false);}}/></label><output>{threshold} / 256</output></div>
    {result.data&&<p>已建立对比索引 {result.data.coverage.indexed} / {result.data.coverage.total} 张。相似候选需人工确认，原文件不会删除。</p>}
    {result.isLoading&&<p role="status">正在查找相似图片</p>}
    {result.isError&&<div role="alert"><p>相似图片读取失败</p><button className="btn outline" onClick={()=>void result.refetch()}><RefreshCw size={16}/>重试</button></div>}
    {result.data&&!result.data.pairs.length&&<p role="status">当前范围内没有相似候选</p>}
    <div className="rc-similarity-list">{result.data?.pairs.filter(pair=>[pair.left,pair.right].every(item=>!item.expiresAt||resourceExpiry(item)>now)).map(pair=><section className="rc-similarity-pair" key={pair.left.id+pair.right.id}>
      {[pair.left,pair.right].map(item=><figure key={item.id}><img src={resourceContentUrl(item)} alt={item.title} loading="lazy"/>
        <figcaption>{canManage&&<input type="checkbox" aria-label={'移出 '+item.title} checked={selected.has(item.id)} disabled={busy||(!selected.has(item.id)&&selected.size>=100)}
          onChange={event=>{setConfirm(false);setSelected(current=>{const next=new Set(current);if(event.target.checked)next.add(item.id);else next.delete(item.id);return next;});}}/>}{item.title}<ResourceRetention item={item} now={now}/></figcaption></figure>)}
      <p>哈希差异 {pair.distance} / 256</p></section>)}</div>
    {result.data?.truncated&&<p role="status">当前仅展示有界候选，未覆盖全部组合。</p>}
    {error&&<p role="alert">{error}</p>}
    {confirm&&<p role="alert">确认将所选 {selected.size} 项从本人资源中心移出？可在“已移出”中恢复。</p>}
    <footer>{after&&<button className="btn outline" disabled={busy} onClick={()=>{setAfter(undefined);setSelected(new Set());setConfirm(false);}}>回到首批</button>}
      {result.data?.hasMore&&<button className="btn outline" disabled={busy} onClick={()=>{setAfter(result.data?.nextCursor??undefined);setSelected(new Set());setConfirm(false);}}><ChevronDown size={16}/>下一批</button>}
      <button className="btn outline" disabled={busy} onClick={onClose}>关闭</button>
      {canManage&&<button className="btn primary" disabled={busy||!selected.size||result.isFetching} onClick={()=>confirm?void hide():setConfirm(true)}>{busy?'正在移出':confirm?'确认移出':'移出所选（'+selected.size+'）'}</button>}</footer>
  </ResourceDialog>;
}

