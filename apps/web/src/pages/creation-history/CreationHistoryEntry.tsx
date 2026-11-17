import { ArrowRight, History } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuthSession } from '../../features/auth/auth-session';
import { creationHistoryApi, creationPath } from '../../services/creation-history-api';
import { apiMode } from '../../services/api-client';

export function CreationHistoryEntry(){
  const {session}=useAuthSession();
  const recent=useQuery({queryKey:['creation-history',session?.id,session?.workspaceId,'recent'],queryFn:()=>creationHistoryApi.list({pageSize:1}),enabled:apiMode==='server',retry:false});
  return <div className="inline-actions history-continue">
    {recent.data?.items[0]&&<Link className="btn primary" to={creationPath(recent.data.items[0].id)}><ArrowRight size={16}/>继续上次创作</Link>}
    <Link className="btn outline" to="/creation-history"><History size={16}/>查看创作记录</Link>
    {recent.isError&&<span role="status">历史记录暂未读取成功，可进入创作记录重试。</span>}
  </div>;
}
