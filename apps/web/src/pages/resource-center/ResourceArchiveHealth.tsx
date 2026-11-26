import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, ChevronDown, RefreshCw, Wrench } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { useRole } from '../../features/auth/useRole';
import { resourceCenterApi, resourceCenterKey, type GenerationArchiveIssue } from '../../services/resource-center-api';
import { canManageResources } from './resource-permissions';
import { ResourceDialog } from './ResourceDialog';

const taskStatuses:Record<string,string>={queued:'排队中',running:'生成中',succeeded:'已完成',failed:'失败',cancelled:'已取消'};
export function ResourceArchiveHealth({scope,onClose}:{scope:string;onClose():void}) {
  const queryClient=useQueryClient(),platform=useOptionalPlatformState(),{role}=useRole();
  const [kind,setKind]=useState<'generation'|'snapshot'>('generation');
  const [confirm,setConfirm]=useState<GenerationArchiveIssue|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useFailureState('修复资源索引');
  const controller=useRef<AbortController|null>(null),locked=useRef(false);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const health=useQuery({queryKey:[...resourceCenterKey,scope,'health'],queryFn:({signal})=>resourceCenterApi.health(signal),staleTime:0});
  const issues=useInfiniteQuery({queryKey:[...resourceCenterKey,scope,'health-issues',kind],initialPageParam:null as string|null,
    queryFn:({pageParam,signal})=>resourceCenterApi.healthIssues(kind,pageParam,signal),
    getNextPageParam:last=>last.pageInfo.hasMore?last.pageInfo.nextCursor??undefined:undefined,staleTime:0});
  const items=[...new Map(issues.data?.pages.flatMap(page=>page.items).map(item=>[item.id,item])??[]).values()];
  const repair=async()=>{
    if(!confirm||locked.current||!canManageResources(role))return;
    locked.current=true;setBusy(true);setError('');
    const abort=new AbortController();controller.current=abort;
    try {
      const result=await resourceCenterApi.repairGeneration(confirm.id,abort.signal);
      if(abort.signal.aborted)return;
      if(!result.repaired||result.taskId!==confirm.id)throw Error('未确认索引修复，请重新检查');
      setConfirm(null);
      platform?.notify('资源索引已修复，已移出资源仍保持移出状态',{duration:3500});
      await queryClient.invalidateQueries({queryKey:resourceCenterKey});
    } catch(cause) {
      if(!abort.signal.aborted)setError(cause);
    } finally {
      locked.current=false;
      if(!abort.signal.aborted)setBusy(false);
    }
  };
  const refresh=()=>{setError('');void health.refetch();void issues.refetch();};
  return <ResourceDialog title="归档检查" busy={busy} onClose={onClose}>
    <div className="rc-health-toolbar"><time>{health.data?'检查时间 '+new Date(health.data.checkedAt).toLocaleString('zh-CN',{hour12:false}):'正在检查'}</time>
      <button className="icon-btn" title="重新检查" aria-label="重新检查" disabled={busy||health.isFetching||issues.isFetching} onClick={refresh}><RefreshCw size={17}/></button></div>
    {health.isError&&<p className="rc-error" role="alert">归档统计暂不可用，请重新检查。</p>}
    {health.data&&!health.isError&&<dl className="rc-health-summary">
      <div><dt>待补来源索引</dt><dd>{health.data.generation.missingSources}</dd></div>
      <div><dt>补偿重试已耗尽</dt><dd>{health.data.generation.exhaustedTasks}</dd></div>
      <div><dt>任务完成但成片不可用</dt><dd>{health.data.generation.missingOutputTasks??0}</dd></div>
      <div><dt>快照图片失败</dt><dd>{health.data.snapshots.failed}</dd></div>
      <div><dt>快照缺图 / 待处理</dt><dd>{health.data.snapshots.missing} / {health.data.snapshots.pending}</dd></div>
    </dl>}
    <div className="rc-health-toolbar"><label>检查类型 <select aria-label="检查类型" value={kind} disabled={busy} onChange={event=>{setKind(event.target.value as typeof kind);setConfirm(null);setError('');}}>
      <option value="generation">生成任务</option><option value="snapshot">选品快照</option></select></label>
      <span>{health.data?(kind==='generation'?health.data.generation.tasks:health.data.snapshots.snapshots)+' 个待检查条目':''}</span></div>
    {error&&<p className="rc-error" role="alert">{error}</p>}
    {confirm&&<section className="rc-health-confirm" aria-label="确认修复资源索引">
      <h4>修复任务 {confirm.id.slice(0,8)} 的资源索引？</h4>
      <p>只补齐已有任务和成片的资源索引，不重新生成、不扣费；原有移出状态和个人名称保持不变。</p>
      <div className="rc-health-controls"><button className="btn outline" disabled={busy} onClick={()=>{setConfirm(null);setError('');}}>取消修复</button>
        <button className="btn primary" disabled={busy} onClick={()=>void repair()}><Wrench size={15}/>{busy?'正在修复':'确认修复'}</button></div>
    </section>}
    {issues.isPending&&<p role="status">正在读取归档条目</p>}
    {issues.isError&&<p className="rc-error" role="alert">归档条目读取失败，请重新检查。</p>}
    {!issues.isPending&&!issues.isError&&!items.length&&<p className="rc-health-empty" role="status">{kind==='generation'?'未发现生成任务索引异常':'未发现待处理或异常快照图片'}</p>}
    <ul className="rc-health-list">{items.map(item=><li key={item.id}>
      <div className="rc-health-description"><h4>{'name' in item?item.name:'生成任务 '+item.id.slice(0,8)}</h4>
        {'name' in item?<p>失败 {item.failed} · 缺图 {item.missing} · 待处理 {item.pending}</p>:
          <p>{taskStatuses[item.status]??'未知状态'} · {item.outputMissing?'成片缺失或不可用，待核查':'缺少 '+item.missingSources+' 条索引 · '+(item.recoveryExhausted?'自动补偿已停止':'待补偿 '+item.recoveryEvents+' 项')}</p>}
        <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('zh-CN',{hour12:false})}</time></div>
      <div className="rc-health-controls">{'name' in item?
        <Link className="btn outline small" to={'/product-selection?snapshot='+encodeURIComponent(item.id)} onClick={onClose}><ArrowUpRight size={15}/>查看快照</Link>:
        <><Link className="btn outline small" to={'/generation-tasks?taskId='+encodeURIComponent(item.id)} onClick={onClose}><ArrowUpRight size={15}/>查看任务</Link>
        {item.outputMissing&&<span role="status">无有效成片，需核查任务</span>}
        {canManageResources(role)&&!item.outputMissing&&<button className="btn outline small" disabled={busy} onClick={()=>{setConfirm(item);setError('');}}><Wrench size={15}/>修复索引</button>}</>}
      </div>
    </li>)}</ul>
    {issues.hasNextPage&&<div className="rc-pagination"><button className="btn outline" disabled={busy||issues.isFetching} onClick={()=>void issues.fetchNextPage()}><ChevronDown size={16}/>{issues.isFetchingNextPage?'加载中':'加载更多条目'}</button></div>}
  </ResourceDialog>;
}

