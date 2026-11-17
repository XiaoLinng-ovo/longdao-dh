import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { useAuthSession } from '../../features/auth/auth-session';
import { creationHistoryApi } from '../../services/creation-history-api';
import { dateTime } from '../../services/billing-api';
import { OperationProgress } from '../../components/OperationProgress';

export function CreationPreparations(){
  const {session}=useAuthSession();
  const [page,setPage]=useState(1);
  const records=useQuery({queryKey:['creation-preparations',session?.id,session?.workspaceId,page],queryFn:()=>creationHistoryApi.preparations(page)});
  if(records.isPending)return <OperationProgress title="正在读取复刻准备记录"/>;
  if(records.isError)return <p role="alert" className="form-error">读取失败：{records.error.message}<button className="btn outline" onClick={()=>void records.refetch()}><RefreshCw size={16}/>重试</button></p>;
  return <section aria-label="复刻准备记录">
    <div className="history-table-wrap"><table className="history-table"><thead><tr><th>复刻资料</th><th>参考图</th><th>参考视频</th><th>更新时间</th><th>操作</th></tr></thead><tbody>{records.data.items.map(record=><tr key={record.id}><td>{record.name}<small className="history-id">{record.id}</small></td><td>{record.imageCount}</td><td>{record.videoCount}</td><td>{dateTime(record.updatedAt)}</td><td><Link className="btn outline small" to={'/recreation/sessions/'+record.id}><ArrowRight size={14}/>继续准备</Link></td></tr>)}</tbody></table></div>
    {!records.data.items.length&&<p className="state-page">暂无复刻准备记录</p>}
    <footer className="history-pagination"><span>共 {records.data.total} 条</span><button className="icon-btn" title="上一页" aria-label="上一页" disabled={!records.data.pageInfo.hasPreviousPage} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={18}/></button><button className="icon-btn" title="下一页" aria-label="下一页" disabled={!records.data.pageInfo.hasNextPage} onClick={()=>setPage(p=>p+1)}><ChevronRight size={18}/></button></footer>
  </section>;
}
