import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { RefreshCw, Search, Save, Copy, X } from 'lucide-react';
import { diagnosticsApi, diagnosticStatuses, type DiagnosticDetail, type DiagnosticOptions } from '../../services/generation-diagnostics-api';
import { taskStatusLabels } from '../generation-tasks/task-failure';
import { useAuthSession } from '../../features/auth/auth-session';
import { appealStatuses } from '../../services/appeals-api';
import './task-diagnostics.css';

const types:Record<string,string>={'frame-analysis':'视频分析',storyboard:'文案分镜','product-video':'视频生成','batch-fission':'批量生成'};
const time=(value:string)=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'});
const initialFilters={status:'failed',handling:'pending',workspaceId:'',userId:'',assigneeId:'',errorCode:''};
const attemptLabels:Record<string,string>={stage:'阶段',sourceRevision:'配置版本',httpStatus:'HTTP 状态',upstreamCode:'上游错误',upstreamRequestId:'上游请求号'};

export function TaskDiagnostics() {
  const {session}=useAuthSession(),client=useQueryClient();
  const [params,setParams]=useSearchParams(),id=params.get('taskId');
  const [draft,setDraft]=useState(initialFilters),[filters,setFilters]=useState<Record<string,string>>(initialFilters),[page,setPage]=useState(1),[saved,setSaved]=useState('');
  const options=useQuery({queryKey:['diagnostics-options',session?.id],queryFn:diagnosticsApi.options});
  const list=useQuery({queryKey:['diagnostics',session?.id,filters,page],queryFn:()=>diagnosticsApi.list({...filters,page,pageSize:20})});
  const detail=useQuery({queryKey:['diagnostic',session?.id,id],queryFn:()=>diagnosticsApi.get(id!),enabled:Boolean(id)});
  const set=(key:keyof typeof initialFilters,value:string)=>setDraft(current=>({...current,[key]:value,...(key==='workspaceId'?{userId:''}:{})}));
  const refresh=async()=>{await Promise.all([client.invalidateQueries({queryKey:['diagnostics']}),client.invalidateQueries({queryKey:['diagnostic']})]);};
  return <div className="task-diagnostics-page">
    <header className="diagnostic-heading"><div><nav aria-label="平台管理"><Link to="/platform-admin">用户与模型</Link><span aria-current="page">任务诊断</span></nav><h1>任务诊断</h1></div><button className="btn outline" aria-label="刷新任务诊断" title="刷新任务诊断" onClick={refresh}><RefreshCw size={16}/></button></header>
    <form className="diagnostic-filters" onSubmit={event=>{event.preventDefault();setFilters({...draft});setPage(1);}}>
      <label>执行状态<select value={draft.status} onChange={e=>set('status',e.target.value)}>{Object.entries({failed:'失败',running:'生成中',queued:'排队中',succeeded:'已完成',cancelled:'已取消'}).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label>处理状态<select value={draft.handling} onChange={e=>set('handling',e.target.value)}><option value="">全部处理状态</option>{Object.entries(diagnosticStatuses).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label>工作区<select value={draft.workspaceId} onChange={e=>set('workspaceId',e.target.value)}><option value="">全部工作区</option>{options.data?.workspaces.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label>创建者<select value={draft.userId} onChange={e=>set('userId',e.target.value)}><option value="">全部创建者</option>{options.data?.users.filter(o=>!draft.workspaceId||o.workspaceId===draft.workspaceId).map(o=><option key={o.id+o.workspaceId} value={o.id}>{o.name}</option>)}</select></label>
      <label>负责人<select value={draft.assigneeId} onChange={e=>set('assigneeId',e.target.value)}><option value="">全部负责人</option>{options.data?.admins.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label>错误码<input value={draft.errorCode} maxLength={100} onChange={e=>set('errorCode',e.target.value)}/></label>
      <button className="btn primary" type="submit"><Search size={16}/>查询</button>
    </form>
    {options.isError&&<p role="alert">筛选选项加载失败：{options.error.message}<button className="btn ghost" onClick={()=>void options.refetch()}>重试</button></p>}
    <div className={'diagnostic-layout'+(id?' has-detail':'')}>
      <section className="diagnostic-list" aria-label="异常任务列表">
        {list.isPending&&<p role="status">正在加载任务…</p>}{list.isError&&<p role="alert">{list.error.message}</p>}
        {list.data&&<><div className="diagnostic-table-scroll"><table><thead><tr><th>商品与视频</th><th>用户 / 工作区</th><th>执行 / 处理</th><th>原因</th><th>更新 / 负责人</th><th>操作</th></tr></thead><tbody>{list.data.items.map(task=><tr key={task.id} aria-selected={id===task.id}>
          <td><strong>{task.productName||'未关联商品'}</strong><span>{task.videoTitle||'未关联参考视频'}</span><small>{types[task.type]??task.type}</small></td>
          <td>{task.userName||'历史任务'}<span>{task.workspaceName}</span></td>
          <td><span className="tag">{taskStatusLabels[task.status]??'未知状态'}</span><span>{diagnosticStatuses[task.handling]}</span></td>
          <td><span>{task.errorCode||'—'}</span><span className="diagnostic-reason">{task.errorMessage||'—'}</span></td>
          <td>{time(task.updatedAt)}<span>{task.assigneeName||'未分配'}</span></td>
          <td><button className="btn ghost small" onClick={()=>setParams({taskId:task.id})}>查看诊断</button></td>
        </tr>)}</tbody></table></div>{!list.data.items.length&&<p className="empty">暂无符合条件的任务</p>}
        <footer><span>共 {list.data.total} 条 · 第 {page} 页</span><button className="btn outline small" disabled={!list.data.pageInfo.hasPreviousPage} onClick={()=>setPage(p=>p-1)}>上一页</button><button className="btn outline small" disabled={!list.data.pageInfo.hasNextPage} onClick={()=>setPage(p=>p+1)}>下一页</button></footer></>}
      </section>
      {id&&<aside className="diagnostic-detail" aria-label="任务诊断详情"><header><h2>诊断详情</h2><button className="btn ghost" aria-label="关闭诊断详情" title="关闭诊断详情" onClick={()=>setParams({})}><X size={16}/></button></header>
        {detail.isPending&&<p role="status">正在读取诊断…</p>}{detail.isError&&<p role="alert">{detail.error.message}</p>}
        {saved&&<p role="status">{saved}</p>}
        {detail.data&&<DiagnosticContent key={detail.data.id+':'+detail.data.version+':'+detail.data.taskRevision} data={detail.data} options={options.data} onSaved={async()=>{await refresh();setSaved('处理记录已保存');}}/>}</aside>}
    </div>
  </div>;
}

function DiagnosticContent({data,options,onSaved}:{data:DiagnosticDetail;options?:DiagnosticOptions;onSaved:()=>Promise<void>}) {
  const [status,setStatus]=useState(data.handling),[assignee,setAssignee]=useState(data.assigneeId??''),[note,setNote]=useState(''),[copied,setCopied]=useState('');
  const requestKey=useRef(crypto.randomUUID()),lock=useRef(false);
  const save=useMutation({mutationFn:()=>diagnosticsApi.save(data.id,{status,assigneeId:assignee||null,note,version:data.version,requestKey:requestKey.current,taskRevision:data.taskRevision}),onSuccess:onSaved});
  const edit=()=>{requestKey.current=crypto.randomUUID();};
  return <>
    <div className="diagnostic-task-id"><code>{data.id}</code><button className="btn ghost" aria-label="复制诊断任务 ID" title="复制任务 ID" onClick={async()=>{try{await navigator.clipboard.writeText(data.id);setCopied('已复制');}catch{setCopied('复制失败');}}}><Copy size={15}/></button><span role="status">{copied}</span></div>
    <h3>{data.productName||'未关联商品'}</h3><p>{data.videoTitle||'未关联参考视频'}</p>
    <dl><div><dt>执行状态</dt><dd>{taskStatusLabels[data.status]??'未知状态'}</dd></div><div><dt>诊断状态</dt><dd>{diagnosticStatuses[data.handling]}</dd></div><div><dt>服务商请求号</dt><dd>{data.providerRequestId||'未记录'}</dd></div><div><dt>重试次数</dt><dd>{data.retryCount}</dd></div><div><dt>接续模式</dt><dd>{data.transitionMode==='tail-reference'?'尾帧参考接续':data.transitionMode==='cut'?'普通切镜':'未知模式，需核查'}</dd></div></dl>
    <section><h3>故障与恢复边界</h3><p>{data.errorCode}</p><p>{data.errorMessage||'未记录错误'}</p><p className="diagnostic-warning">{data.recovery}</p><dl>{Object.entries(attemptLabels).map(([key,label])=>{const value=data.attempt[key];return value!==undefined&&value!==''?<div key={key}><dt>{label}</dt><dd>{value}</dd></div>:null;})}</dl></section>
    <section><h3>片段与接续来源</h3>{!data.shots.length&&<p>暂无片段断点</p>}{data.shots.map(s=><details key={s.variant+':'+s.shot}><summary>第 {s.variant} 版 · 镜头 {s.shot} · {s.assetId&&s.assetStatus==='ready'&&!s.deleted?'已保存':s.providerJobId?'已有服务商任务':'提交结果待核对'}</summary><dl><div><dt>服务商任务号</dt><dd>{s.providerJobId||'未记录'}</dd></div><div><dt>资产 ID</dt><dd>{s.assetId||'未保存'}</dd></div></dl>{s.bindingInvalid?<p>接续记录无效，禁止直接复用</p>:s.binding?<><p>版本：{s.binding.version}</p>{s.binding.predecessor?<dl>{Object.entries(s.binding.predecessor).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>:<p>首段：商品参考图</p>}</>:<p>普通切镜或历史未记录</p>}</details>)}</section>
    {data.structuredGeneration && <section><h3>脚本生成与恢复</h3>
      <p>{data.structuredGeneration.pendingScript ? '待审核脚本已保留' : '暂无待审核脚本检查点'} · 已保存审核稿 {data.structuredGeneration.completedScripts} 版</p>
      {data.structuredGeneration.lastAuditRecovery && <p>最近一次格式恢复：第 {data.structuredGeneration.lastAuditRecovery.variant} 版，第 {data.structuredGeneration.lastAuditRecovery.attempt} 次审核</p>}
      {data.structuredGeneration.stages.map(stage => <div key={`${stage.variant}:${stage.stage}`}>
        <h4>第 {stage.variant} 版 · {({concept:'创意方案',script:'脚本创作',audit:'成稿审核'} as Record<string,string>)[stage.stage] ?? '未知阶段'}</h4>
        <p>调用预算 {stage.used}/{stage.limit} · 失败响应 {stage.failed} · 格式异常 {stage.formatFailures}</p>
        {stage.uncertain > 0 ? <p className="diagnostic-warning">存在执行结果待核对的请求，已停止自动重发</p> : stage.used >= stage.limit ? <p>本阶段调用额度已用完，刷新或重试不会追加额度</p> : null}
        {stage.paths.length > 0 && <p>结构异常位置：{stage.paths.map(path => <code key={path}>{path || '/'}</code>)}</p>}
      </div>)}
    </section>}
    <section><h3>关联申诉</h3>{data.appeals.length?data.appeals.map(a=><p key={a.id}><Link to={'/admin/appeals/'+a.id}>{appealStatuses[a.status]??a.status} · 查看工单</Link></p>):<p>暂无关联申诉</p>}</section>
    <details><summary>Token 用量与执行历史</summary><p>{Object.entries(data.usage).map(([k,v])=>`${k}: ${v}`).join(' · ')||'未记录 Token 用量'}</p>{data.events.map((e,i)=><p key={i}>{time(e.createdAt)} · {e.action} · {e.fromStatus} → {e.toStatus}</p>)}</details>
    <section><h3>处理记录</h3>{!data.history.length&&<p>暂无处理记录</p>}{data.history.map(e=><article key={e.id}><strong>{diagnosticStatuses[e.status]} · {e.actor}</strong><time>{time(e.createdAt)}</time><p>{e.note}</p></article>)}</section>
    <form className="diagnostic-record-form" onSubmit={e=>{e.preventDefault();if(lock.current)return;lock.current=true;save.mutate(undefined,{onSettled:()=>{lock.current=false;}});}}>
      <h3>登记处理结论</h3><fieldset disabled={save.isPending}>
      <label>处理状态<select value={status} onChange={e=>{setStatus(e.target.value);edit();}}>{Object.entries(diagnosticStatuses).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label>负责人<select value={assignee} onChange={e=>{setAssignee(e.target.value);edit();}}><option value="">未分配</option>{assignee&&!options?.admins.some(o=>o.id===assignee)&&<option value={assignee}>{data.assigneeName||'原负责人（需重新分配）'}</option>}{options?.admins.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label>处理说明<textarea required minLength={2} maxLength={3000} rows={4} value={note} onChange={e=>{setNote(e.target.value);edit();}}/></label>
      {save.isError&&<p role="alert">{save.error.message}</p>}<button className="btn primary" disabled={save.isPending||note.trim().length<2} type="submit"><Save size={16}/>{save.isPending?'保存中…':'保存处理记录'}</button></fieldset>
    </form>
  </>;
}
