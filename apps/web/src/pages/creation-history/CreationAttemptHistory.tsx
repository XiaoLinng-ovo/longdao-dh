import { useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useAuthSession } from '../../features/auth/auth-session';
import { creationHistoryApi } from '../../services/creation-history-api';
import { dateTime } from '../../services/billing-api';
import './creation-history.css';

const stageNames:Record<string,string>={analysis:'参考理解',transcript:'参考口播理解',storyboard:'新脚本 / 分镜',generate:'视频生成'};
const statusNames:Record<string,string>={queued:'排队中',running:'执行中',succeeded:'已成功',failed:'失败',cancelled:'已取消'};
export function CreationAttemptHistory({batchId}:{batchId:string}){
  const {session}=useAuthSession(),[open,setOpen]=useState(false),[page,setPage]=useState(1);
  const records=useQuery({queryKey:['creation-attempts',session?.id,session?.workspaceId,batchId,page],queryFn:()=>creationHistoryApi.attempts(batchId,page),enabled:open,refetchInterval:open?5000:false,retry:false});
  return <details className="creation-attempts" onToggle={event=>setOpen(event.currentTarget.open)}><summary>全部执行记录与重试历史</summary>
    {open&&<>{records.isPending&&<p role="status">正在读取执行记录…</p>}{records.isError&&<p role="alert">{records.error.message}<button className="icon-btn" title="重新读取执行记录" aria-label="重新读取执行记录" onClick={()=>void records.refetch()}><RefreshCw size={16}/></button></p>}
      {records.data&&<><div className="history-table-wrap"><table className="history-table"><thead><tr><th>任务 ID</th><th>素材 / 阶段</th><th>状态</th><th>错误原因</th><th>更新时间</th></tr></thead><tbody>{records.data.items.map(task=><tr key={task.id}><td className="history-attempt-id">{task.id}{task.reused&&<small>复用已有成果</small>}</td><td>素材 {task.position+1} · {stageNames[task.stage]??task.stage}{task.variant>0?` · 第 ${task.variant} 版`:''}</td><td>{statusNames[task.status]??task.status}{task.status==='running'?` ${task.progress}%`:''}</td><td>{task.errorCode&&<small>{task.errorCode}</small>}{task.error||'—'}</td><td>{dateTime(task.updatedAt)}</td></tr>)}</tbody></table></div>
      {!records.data.items.length&&<p>尚无执行任务</p>}<div className="history-pagination"><span>共 {records.data.total} 次记录</span><button className="icon-btn" title="上一页记录" aria-label="上一页记录" disabled={!records.data.pageInfo.hasPreviousPage} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={18}/></button><button className="icon-btn" title="下一页记录" aria-label="下一页记录" disabled={!records.data.pageInfo.hasNextPage} onClick={()=>setPage(p=>p+1)}><ChevronRight size={18}/></button></div></>}
    </>}
  </details>;
}
