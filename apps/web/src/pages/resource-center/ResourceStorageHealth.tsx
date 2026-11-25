import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, RefreshCw, ScanSearch } from 'lucide-react';
import { useFailureState } from '../../app/useFailureFeedback';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { useRole } from '../../features/auth/useRole';
import { resourceCenterApi, resourceCenterKey, type ObjectCheckStatus } from '../../services/resource-center-api';
import { canManageResources } from './resource-permissions';
import { ResourceDialog } from './ResourceDialog';

const labels:Record<ObjectCheckStatus,string>={present:'文件正常',missing:'文件缺失','access-denied':'存储拒绝访问',unreachable:'网络或存储不可达','size-mismatch':'文件大小不符',unchecked:'尚未检查'};
export function ResourceStorageHealth({scope,onClose}:{scope:string;onClose():void}){
  const [selected,setSelected]=useState<Set<string>>(new Set()),[busy,setBusy]=useState(false);
  const [error,report]=useFailureState('检查资源文件');
  const controller=useRef<AbortController|null>(null),locked=useRef(false);
  const platform=useOptionalPlatformState(),cache=useQueryClient(),{role}=useRole();
  useEffect(()=>()=>controller.current?.abort(),[]);
  const result=useInfiniteQuery({queryKey:[...resourceCenterKey,scope,'storage-health'],initialPageParam:null as string|null,
    queryFn:({pageParam,signal})=>resourceCenterApi.storageHealth(pageParam,signal),getNextPageParam:last=>last.pageInfo.hasMore?last.pageInfo.nextCursor??undefined:undefined,staleTime:0});
  const items=[...new Map(result.data?.pages.flatMap(page=>page.items).map(item=>[item.id,item])??[]).values()];
  const check=async()=>{
    if(locked.current||!selected.size)return;
    locked.current=true;setBusy(true);report('');const abort=new AbortController();controller.current=abort;
    try{
      const response=await resourceCenterApi.checkStorage([...selected],abort.signal);if(abort.signal.aborted)return;
      const failed=response.items.filter(item=>item.status!=='present');
      if(failed.length||response.failed.length)report(failed.length+' 项文件异常，'+response.failed.length+' 项无权访问或已变化，请查看检查结果');
      else platform?.notify(response.items.length+' 项资源文件检查通过',{duration:3500});
      setSelected(new Set());await cache.invalidateQueries({queryKey:resourceCenterKey});
    }catch(cause){if(!abort.signal.aborted)report(cause);}
    finally{locked.current=false;if(!abort.signal.aborted)setBusy(false);}
  };
  return <ResourceDialog title="文件检查" busy={busy} onClose={onClose}>
    <div className="rc-health-toolbar"><span>资源文件</span><button className="icon-btn" title="刷新检查结果" aria-label="刷新检查结果" disabled={busy||result.isFetching} onClick={()=>void result.refetch()}><RefreshCw size={17}/></button></div>
    {result.data&&<dl className="rc-health-summary">{result.data.pages[0].summary.map(item=><div key={item.status}><dt>{labels[item.status]}</dt><dd>{item.count}</dd></div>)}</dl>}
    {result.isPending&&<p role="status">正在读取文件检查结果</p>}
    {result.isError&&<p role="alert" className="rc-error">文件检查结果读取失败，请重试。</p>}
    {error&&<p role="alert" className="rc-error">{error}</p>}
    {!result.isPending&&!result.isError&&!items.length&&<p role="status">暂无可检查的资源文件</p>}
    <ul className="rc-health-list">{items.map(item=><li key={item.id}><div className="rc-health-description">
      <h4>{canManageResources(role)&&<input type="checkbox" aria-label={'检查 '+item.id} checked={selected.has(item.id)} disabled={busy||(!selected.has(item.id)&&selected.size>=5)} onChange={event=>setSelected(current=>{const next=new Set(current);if(event.target.checked)next.add(item.id);else next.delete(item.id);return next;})}/>}资源 {item.id.slice(0,8)}</h4>
      <p>{labels[item.status]} · {(Number(item.byteSize)/1024/1024).toFixed(2)} MB</p>
      {item.checkedAt&&<time dateTime={item.checkedAt}>{new Date(item.checkedAt).toLocaleString('zh-CN',{hour12:false})}</time>}
    </div></li>)}</ul>
    <footer>{result.hasNextPage&&<button className="btn outline" disabled={busy||result.isFetching} onClick={()=>void result.fetchNextPage()}><ChevronDown size={16}/>加载更多</button>}
      <button className="btn outline" disabled={busy} onClick={onClose}>关闭</button>
      {canManageResources(role)&&<button className="btn primary" disabled={busy||!selected.size||result.isFetching} onClick={()=>void check()}><ScanSearch size={16}/>{busy?'正在检查':'检查所选（'+selected.size+'/5）'}</button>}
    </footer>
  </ResourceDialog>;
}
