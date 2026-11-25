import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, ArrowRight, ChevronLeft, ChevronRight, Copy, History, Pencil, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthSession } from '../../features/auth/auth-session';
import { apiMode } from '../../services/api-client';
import { creationHistoryApi, creationPath, creationStatus, type CreationRecord } from '../../services/creation-history-api';
import { dateTime } from '../../services/billing-api';
import { OperationProgress } from '../../components/OperationProgress';
import './creation-history.css';
import { CreationPreparations } from './CreationPreparations';

export function CreationHistoryPage(){
  const {session}=useAuthSession(),navigate=useNavigate(),client=useQueryClient();
  const [page,setPage]=useState(1),[q,setQ]=useState(''),[search,setSearch]=useState(''),[kind,setKind]=useState(''),[status,setStatus]=useState('');
  const [archived,setArchived]=useState(false),[from,setFrom]=useState(''),[to,setTo]=useState('');
  const [preparations,setPreparations]=useState(false);
  const [busy,setBusy]=useState(''),[error,setError]=useFailureState('创作记录操作', true);
  const [editing,setEditing]=useState<CreationRecord|null>(null),[title,setTitle]=useState('');
  const guard=useRef(false),copyKeys=useRef(new Map<string,string>()),editInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!editing)return;
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    editInput.current?.focus();
    return ()=>{if(previous?.isConnected)previous.focus();};
  },[editing]);
  const filters={page,pageSize:20,q:search,kind,status,archived,from:from?new Date(from+'T00:00:00').toISOString():undefined,to:to?new Date(to+'T23:59:59.999').toISOString():undefined};
  const records=useQuery({queryKey:['creation-history',session?.id,session?.workspaceId,filters],queryFn:()=>creationHistoryApi.list(filters),enabled:apiMode==='server',refetchInterval:10000});
  const totalPages=records.data?.pageInfo.totalPages;
  useEffect(()=>{
    if(totalPages!==undefined&&page>Math.max(1,totalPages))setPage(Math.max(1,totalPages));
  },[page,totalPages]);
  const perform=async(id:string,run:()=>Promise<void>)=>{
    if(guard.current)return;guard.current=true;setBusy(id);setError('');
    try{await run();await client.invalidateQueries({queryKey:['creation-history']});}
    catch(cause){setError(cause instanceof Error?cause.message:'操作失败，请重试');}
    finally{guard.current=false;setBusy('');}
  };
  const copy=(record:CreationRecord)=>void perform(record.id,async()=>{
    if(!window.confirm('复制为独立创作？将保留可复用的脚本和参考资料，不启动生成；视频制作前需要重新确认。'))return;
    const key=copyKeys.current.get(record.id)??crypto.randomUUID();copyKeys.current.set(record.id,key);
    const batch=await creationHistoryApi.copy(record.id,key);copyKeys.current.delete(record.id);navigate(creationPath(batch.id));
  });
  const remove=(record:CreationRecord)=>{
    if(!window.confirm(`删除「${record.name}」？此操作无法撤销，原始素材和已生成的视频会保留。`))return;
    void perform(record.id,async()=>{
      await creationHistoryApi.remove(record.id);
      const deletedBatch={queryKey:['fission-batch',session?.id,session?.workspaceId],predicate:(query:{queryKey:readonly unknown[];state:{data:unknown}})=>
        query.queryKey.includes(record.id)||(query.state.data as {id?:string}|undefined)?.id===record.id};
      await client.cancelQueries(deletedBatch);
      client.removeQueries(deletedBatch);
      await Promise.all([
        client.invalidateQueries({queryKey:['fission-batch',session?.id,session?.workspaceId]}),
        client.invalidateQueries({queryKey:['platform-data','generation-tasks']}),
      ]);
    });
  };
  if(apiMode!=='server')return <section className="state-page"><h2>创作记录</h2><p>请连接服务端后查看已保存的创作。</p></section>;
  return <div className="page creation-history-page">
    <header className="page-header"><div><h2>创作记录</h2><span className="history-scope">我的创作 · 当前企业</span></div><div className="inline-actions"><button className="icon-btn" title="刷新记录" aria-label="刷新记录" disabled={!preparations&&records.isFetching} onClick={()=>{if(preparations)void client.invalidateQueries({queryKey:['creation-preparations']});else void records.refetch();}}><RefreshCw size={17}/></button><Link className="btn primary" to="/product-selection"><Plus size={16}/>新建创作</Link></div></header>
    <div className="history-tabs" role="tablist" aria-label="记录范围">{[false,true].map(value=><button key={String(value)} role="tab" aria-selected={!preparations&&archived===value} onClick={()=>{setPreparations(false);setArchived(value);setPage(1);}}>{value?<Archive size={16}/>:<History size={16}/>} {value?'已归档':'创作记录'}</button>)}<button role="tab" aria-selected={preparations} onClick={()=>setPreparations(true)}>复刻准备</button></div>
    {preparations?<CreationPreparations/>:<>
    <form className="history-filters" onSubmit={event=>{event.preventDefault();setSearch(q.trim());setPage(1);}}>
      <label className="history-search"><Search size={16}/><input aria-label="搜索创作" placeholder="创作名称、商品、完整任务 ID" maxLength={200} value={q} onChange={e=>setQ(e.target.value)}/><button type="submit" className="icon-btn" title="搜索" aria-label="搜索"><ArrowRight size={16}/></button></label>
      <label>类型<select value={kind} onChange={e=>{setKind(e.target.value);setPage(1);}}><option value="">全部类型</option><option value="product">商品裂变</option><option value="recreation">视频 / 图片复刻</option></select></label>
      <label>状态<select value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}><option value="">全部状态</option>{Object.entries(creationStatus).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
      <label>开始日期<input type="date" aria-label="开始日期" value={from} max={to||undefined} onChange={e=>{setFrom(e.target.value);setPage(1);}}/></label>
      <label>结束日期<input type="date" aria-label="结束日期" value={to} min={from||undefined} onChange={e=>{setTo(e.target.value);setPage(1);}}/></label>
    </form>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {records.isError&&<div className="form-error" role="alert">记录读取失败：{records.error.message}<button className="btn outline small" onClick={()=>void records.refetch()}><RefreshCw size={14}/>重试</button></div>}
    {records.isPending?<OperationProgress title="正在读取创作记录"/>:!records.data?.items.length&&!records.isError?<section className="state-page"><History size={28}/><h3>{archived?'暂无归档记录':'暂无符合条件的创作记录'}</h3></section>:records.data&&<>
      <div className="history-table-wrap"><table className="history-table"><thead><tr><th>创作</th><th>类型</th><th>状态</th><th>成片 / 计划</th><th>最近活动</th><th>操作</th></tr></thead><tbody>{records.data.items.map(record=><tr key={record.id}>
        <td><Link className="history-name" to={creationPath(record.id)}>{record.name}</Link><small className="history-id">{record.id}</small>{record.copiedFromBatchId&&<Link className="history-origin" to={creationPath(record.copiedFromBatchId)}>查看原创作</Link>}</td>
        <td>{record.kind==='product'?'商品裂变':'视频 / 图片复刻'}<small>{record.itemCount} 条参考素材</small></td>
        <td><span className={'history-status '+record.status}>{creationStatus[record.status]??record.status}</span>{record.failed>0&&<small>{record.failed} 个失败阶段</small>}</td>
        <td>{record.completed} / {record.planned}</td><td>{dateTime(record.lastActivity)}</td>
        <td><div className="history-actions"><Link className="btn outline small" to={creationPath(record.id)}><ArrowRight size={14}/>打开创作</Link>
          <button className="icon-btn" title="复制为新创作" aria-label={'复制创作 '+record.name} disabled={Boolean(busy)} onClick={()=>copy(record)}><Copy size={16}/></button>
          <button className="icon-btn" title="重命名" aria-label={'重命名 '+record.name} disabled={Boolean(busy)} onClick={()=>{setEditing(record);setTitle(record.name);}}><Pencil size={16}/></button>
          <button className="icon-btn" title={archived?'取消归档':'归档，不停止任务或删除成果'} aria-label={(archived?'取消归档 ':'归档 ')+record.name} disabled={Boolean(busy)} onClick={()=>void perform(record.id,async()=>{if(!archived&&!window.confirm('归档只收起记录，不停止执行中的任务，也不删除成果。继续归档？'))return;await creationHistoryApi.metadata(record.id,{archived:!archived});})}>{archived?<ArchiveRestore size={16}/>:<Archive size={16}/>}</button>
          <button type="button" className="icon-btn history-delete" title={record.hasActiveTasks?'还有任务排队或执行中，结束后可删除':'删除创作记录'} aria-label={'删除创作 '+record.name} disabled={Boolean(busy)||record.hasActiveTasks} onClick={()=>remove(record)}><Trash2 size={16} aria-hidden="true"/></button>
        </div></td></tr>)}</tbody></table></div>
      <footer className="history-pagination"><span>共 {records.data.total} 条 · 第 {page} / {Math.max(1,records.data.pageInfo.totalPages)} 页</span><button className="icon-btn" title="上一页" aria-label="上一页" disabled={!records.data.pageInfo.hasPreviousPage} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={18}/></button><button className="icon-btn" title="下一页" aria-label="下一页" disabled={!records.data.pageInfo.hasNextPage} onClick={()=>setPage(p=>p+1)}><ChevronRight size={18}/></button></footer>
    </>}
    </>}
    <div className="history-links"><Link to="/generation-tasks">全部阶段任务与历史独立任务</Link><Link to="/resource-center">已生成资源</Link></div>
    {editing&&<div className="history-dialog-backdrop" onKeyDown={event=>{
      if(event.key==='Escape'&&!busy)setEditing(null);
      if(event.key!=='Tab')return;
      const controls=event.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled)');
      const first=controls[0],last=controls[controls.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    }}><form role="dialog" aria-modal="true" aria-labelledby="history-rename-title" className="history-dialog" onSubmit={event=>{event.preventDefault();void perform(editing.id,async()=>{await creationHistoryApi.metadata(editing.id,{title:title.trim()});setEditing(null);});}}><h3 id="history-rename-title">重命名创作</h3><label>创作名称<input ref={editInput} required maxLength={120} value={title} onChange={e=>setTitle(e.target.value)}/></label>{error&&<p role="alert" className="form-error">{error}</p>}<footer><button type="button" className="btn outline" disabled={Boolean(busy)} onClick={()=>setEditing(null)}>取消</button><button className="btn primary" disabled={Boolean(busy)||!title.trim()}>保存</button></footer></form></div>}
  </div>;
}
