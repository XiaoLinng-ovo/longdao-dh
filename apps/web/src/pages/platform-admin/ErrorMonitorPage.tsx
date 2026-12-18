import { Fragment, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, RefreshCw, Search } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { billingRequest } from '../../services/billing-api';
import { useOptionalAuthSession } from '../../features/auth/auth-session';
import './platform-admin.css';
import './error-monitor.css';

const categories = {api:'接口',business:'业务',browser:'浏览器',environment:'环境',file:'文件',alert:'告警'} as const;
const levels = {info:'信息',warning:'警告',error:'错误'} as const;
type Event = {id:string; occurredAt:string; category:keyof typeof categories; severity:keyof typeof levels; module:string;
  code:string; stage:string; message:string; suggestion:string; taskId?:string; videoId?:string; requestId?:string;
  sessionId?:string; details:Record<string,string|number|boolean>};
type Result = {items:Event[]; total:number; pageInfo:{hasNextPage:boolean;hasPreviousPage:boolean}};
const dateFormat=new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'medium'});
function localDateTime(iso?:string) {
  if(!iso)return '';
  const date=new Date(iso);
  return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16);
}

export function ErrorMonitorPage() {
  const auth=useOptionalAuthSession();
  const [page,setPage]=useState(1);
  const [expanded,setExpanded]=useState<string|null>(null);
  const [filters,setFilters]=useState<Record<string,string>>({});
  const [invalid,setInvalid]=useState(false);
  const logs=useQuery({queryKey:['platform-error-monitor',auth?.session?.id,filters,page],gcTime:0,retry:false,
    queryFn:()=>billingRequest<Result>('platform/error-monitor?'+new URLSearchParams({...filters,page:String(page)}),undefined,'GET')});
  function search(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields=Object.fromEntries([...new FormData(event.currentTarget)].map(([key,value])=>[key,String(value).trim()]).filter(([,value])=>value));
    if(fields.from&&fields.to&&fields.from>fields.to){setInvalid(true);return;}
    for(const key of ['from','to']) if(fields[key]) fields[key]=new Date(fields[key]!).toISOString();
    setInvalid(false);setPage(1);setExpanded(null);setFilters(fields);
  }
  return <div className="platform-admin-page error-monitor">
    <div className="page-header"><div><nav aria-label="平台管理"><Link to="/platform-admin">用户与模型</Link> · <Link to="/platform-admin/tasks">任务诊断</Link></nav><h2>错误监控中心</h2></div>
      <button className="btn outline" type="button" onClick={()=>void logs.refetch()} disabled={logs.isFetching}><RefreshCw size={16}/>刷新</button></div>
    <form className="error-monitor-filters" onSubmit={search} key={JSON.stringify(filters)}>
      <label>日志类型<select name="category" defaultValue={filters.category??''}><option value="">全部类型</option>{Object.entries(categories).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      <label>级别<select name="severity" defaultValue={filters.severity??''}><option value="">全部级别</option>{Object.entries(levels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      <label>模块<input name="module" maxLength={128} placeholder="buyin-collector" defaultValue={filters.module}/></label>
      <label>错误码<input name="code" maxLength={128} defaultValue={filters.code}/></label>
      <label>任务 ID<input name="taskId" maxLength={128} defaultValue={filters.taskId}/></label>
      <label>视频 ID<input name="videoId" maxLength={128} defaultValue={filters.videoId}/></label>
      <label>请求编号<input name="requestId" maxLength={128} defaultValue={filters.requestId}/></label>
      <label>会话 ID<input name="sessionId" maxLength={128} defaultValue={filters.sessionId}/></label>
      <label>开始时间<input type="datetime-local" name="from" defaultValue={localDateTime(filters.from)}/></label>
      <label>结束时间<input type="datetime-local" name="to" defaultValue={localDateTime(filters.to)}/></label>
      <button className="btn primary" type="submit"><Search size={16}/>查询</button>
    </form>
    {invalid&&<p role="alert">开始时间不能晚于结束时间。</p>}
    {logs.isPending&&<p role="status">正在读取日志…</p>}
    {logs.isError&&<p role="alert">{logs.error.message}</p>}
    {!logs.isError&&logs.data&&<>
      <div className="error-monitor-meta"><span>{filters.from||filters.to?'自定义时间范围':'最近 24 小时'}</span><span>{logs.data.total} 条记录</span></div>
      {!logs.data.items.length?<p role="status">暂无匹配日志</p>:<div className="error-monitor-table"><table>
        <thead><tr><th scope="col">时间</th><th scope="col">类型 / 级别</th><th scope="col">模块 / 阶段</th><th scope="col">事件 / 错误码</th><th scope="col">任务 / 视频</th><th scope="col">详情</th></tr></thead>
        <tbody>{logs.data.items.map(event=><Fragment key={event.id}>
          <tr><td>{dateFormat.format(new Date(event.occurredAt))}</td><td><span>{categories[event.category]}</span><small className={`monitor-level-${event.severity}`}>{levels[event.severity]}</small></td>
            <td><code>{event.module}</code><small>{event.stage}</small></td><td><code>{event.code}</code>{event.message!==event.code&&<small>{event.message}</small>}</td>
            <td><code>{event.taskId||'—'}</code>{event.videoId&&<small>{event.videoId}</small>}</td>
            <td><button type="button" className="icon-btn" aria-label={`查看 ${event.code} 详情`} title="查看详情" aria-expanded={expanded===event.id} onClick={()=>setExpanded(expanded===event.id?null:event.id)}><ChevronDown size={16}/></button></td></tr>
          {expanded===event.id&&<tr className="error-monitor-detail"><td colSpan={6}>
            {event.suggestion&&<p><strong>排查建议：</strong>{event.suggestion}</p>}
            <dl>{Object.entries({'请求编号':event.requestId,'会话 ID':event.sessionId,...event.details}).filter(([,value])=>value!==undefined&&value!==null).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{String(value)}</dd></div>)}</dl>
            {event.taskId&&<button type="button" className="btn outline" onClick={()=>{setPage(1);setExpanded(null);setFilters({taskId:event.taskId!,...(filters.from?{from:filters.from}:{}),...(filters.to?{to:filters.to}:{})});}}>查看此任务全部日志</button>}
          </td></tr>}
        </Fragment>)}</tbody></table></div>}
      <div className="error-monitor-pagination">
        <button className="btn outline" type="button" aria-label="上一页" title="上一页" disabled={!logs.data.pageInfo.hasPreviousPage} onClick={()=>{setExpanded(null);setPage(page-1);}}><ArrowLeft size={16}/></button>
        <span>第 {page} 页</span><button className="btn outline" type="button" aria-label="下一页" title="下一页" disabled={!logs.data.pageInfo.hasNextPage} onClick={()=>{setExpanded(null);setPage(page+1);}}><ArrowRight size={16}/></button>
      </div>
    </>}
  </div>;
}
