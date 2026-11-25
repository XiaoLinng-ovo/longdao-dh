import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Link,useNavigate} from 'react-router-dom';
import {CheckCheck} from 'lucide-react';
import {useAuthSession} from '../../features/auth/auth-session';
import {appealsApi} from '../../services/appeals-api';
import {prepareWorkflowLeave} from '../../services/workflow-leave-guard';
import './appeals.css';
export function NotificationInbox({compact=false,onOpen}:{compact?:boolean;onOpen?:()=>void}){
  const {session,mode}=useAuthSession(),navigate=useNavigate(),client=useQueryClient();
  const [filter,setFilter]=useState('all'),[page,setPage]=useState(1),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const query=useQuery({queryKey:['notifications',session?.id,page,filter],queryFn:()=>appealsApi.notifications(page,filter),enabled:mode==='server'&&Boolean(session?.id),refetchInterval:15000});
  async function read(id?:string,appealId?:string){if(busy)return;setBusy(true);setError('');
    try{if(appealId)await prepareWorkflowLeave();await appealsApi.read(id);await client.invalidateQueries({queryKey:['notifications']});if(appealId){onOpen?.();navigate('/appeals/'+appealId);}}
    catch(cause){setError(cause instanceof Error?cause.message:'消息操作失败');}finally{setBusy(false);}
  }
  return <><header className="appeal-message-heading"><strong>{compact?'消息通知':'消息列表'}{query.data?' · 未读 '+query.data.unread:''}</strong><Link to={compact?'/messages':'/appeals'} onClick={e=>{e.preventDefault();void prepareWorkflowLeave().then(()=>{onOpen?.();navigate(compact?'/messages':'/appeals');}).catch(cause=>setError(cause instanceof Error?cause.message:'页面切换失败'));}}>{compact?'全部消息':'我的申诉'}</Link></header>
    {!compact&&<div className="appeal-filters"><label>消息筛选<select value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);}}><option value="all">全部</option><option value="unread">未读</option><option value="appeal">申诉</option></select></label><button className="btn outline small" disabled={busy||!query.data?.unread} onClick={()=>void read()}><CheckCheck size={16}/>全部已读</button></div>}
    {query.isPending&&mode==='server'&&<p role="status">正在读取消息…</p>}{query.isError&&<p role="alert">{query.error.message}<button className="btn outline small" onClick={()=>void query.refetch()}>重试</button></p>}{error&&<p role="alert">{error}</p>}
    <div className="appeal-messages">{(compact?query.data?.items.slice(0,5):query.data?.items)?.map(item=><button type="button" key={item.id} className={'appeal-message '+(!item.readAt?'unread':'')} disabled={busy} onClick={()=>void read(item.id,item.appealId)}><strong>{!item.readAt?'未读 · ':''}{item.title}</strong><time>{new Date(item.createdAt).toLocaleString('zh-CN')}</time></button>)}</div>
    {query.data&&!query.data.items.length&&<p>暂无消息</p>}
    {!compact&&query.data&&<footer><button className="btn outline small" disabled={page===1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>第 {page} 页</span><button className="btn outline small" disabled={page*20>=(filter==='unread'?query.data.unread:query.data.total)} onClick={()=>setPage(p=>p+1)}>下一页</button></footer>}
  </>;
}
export function MessageCenter(){return <div className="appeal-page"><header><h1>消息中心</h1></header><NotificationInbox/></div>;}

