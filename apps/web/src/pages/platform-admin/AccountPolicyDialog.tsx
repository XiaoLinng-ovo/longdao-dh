import { useEffect, useState } from 'react';
import { Ban, ShieldCheck } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { enterpriseRequest } from '../../services/enterprise-api';
import { useOptionalAuthSession } from '../../features/auth/auth-session';
import type { PlatformAdminUser } from '../../features/workspace/types';
import { platformDataClient } from '../../services/data/platform-data-client';
import { AccountActionDialog } from '../../components/AccountActionDialog';
import { useAccountFeedback } from '../../components/useAccountFeedback';
import '../enterprise/account.css';
import '../enterprise/enterprise.css';

export function AccountPolicyDialog({user,onClose,onSaved}:{user:PlatformAdminUser;onClose():void;onSaved(message:string):void}) {
  const restoring=user.status==='suspended'||!user.canUsePlatform;
  const [busy,setBusy]=useState(false),[reason,setReason]=useState(''),[category,setCategory]=useState(restoring?'解除限制':'安全风险'),[takeover,setTakeover]=useState(false),[error,setError]=useState('');
  const [commandKey,setCommandKey]=useState(()=>crypto.randomUUID());
  const cache=useQueryClient(),{notify,toast}=useAccountFeedback();
  const auth=useOptionalAuthSession();
  const impact=useQuery({queryKey:['account-policy-impact',user.id],enabled:auth?.mode==='server',retry:false,
    queryFn:()=>enterpriseRequest<{tasks:{queued:number;running:number};memberships:Array<{name:string;role:string;status:string}>}>('admin/users/'+user.id+'/impact',undefined,'GET')});
  useEffect(()=>{if(impact.error)notify(impact.error.message,true);},[impact.error,notify]);
  function edit(){setCommandKey(crypto.randomUUID());}
  async function submit(){
    setBusy(true);setError('');
    try{
      const saved=await platformDataClient.admin!.users.update(user.id,{status:restoring?'active':'suspended',...(restoring?{canUsePlatform:true}:{}),reason:category+(reason.trim()?'：'+reason.trim():''),confirmTakeover:takeover,commandKey});
      await cache.cancelQueries({queryKey:['platform-admin-users']});
      cache.setQueryData<PlatformAdminUser[]>(['platform-admin-users'],current=>current?.map(item=>item.id===user.id?{...item,...saved}:item));
      void cache.invalidateQueries({queryKey:['platform-admin-users']});
      void cache.invalidateQueries({queryKey:['account-governance']});
      onSaved(restoring?'账号已恢复，请用户重新登录':'账号已停用，旧会话已撤销');
      onClose();
    }catch(cause){const text=cause instanceof Error?cause.message:'账号状态更新失败';setError(text);notify(text,true);}
    finally{setBusy(false);}
  }
  return <AccountActionDialog title={restoring?'恢复账号':'停用账号'} busy={busy} onClose={onClose}>
    <p><strong>{user.displayName}</strong> · {user.email}</p><p>{user.workspaceName??'未归属企业'}</p>
    {impact.isLoading&&<p role="status">正在核对受影响任务</p>}
    {impact.error&&<p role="alert">{impact.error.message}</p>}
    {impact.data&&<><p>排队任务 {impact.data.tasks.queued} 项，执行中任务 {impact.data.tasks.running} 项。</p>{impact.data.memberships.map((item,index)=><p key={item.name+index}>{item.name} · {item.status==='active'?'成员关系有效':'企业成员已禁用'}</p>)}</>}
    <p>{restoring?'恢复账号状态并允许平台访问。用户必须重新登录，不恢复旧会话、已移除成员关系或历史任务。':'确认后立即禁止登录和业务访问，撤销全部会话。未开始任务取消，企业资源保留；已提交上游的请求可能仍产生费用。'}</p>
    <form className="enterprise-form" onSubmit={event=>{event.preventDefault();void submit();}}>
      <label>原因分类<select value={category} disabled={busy} onChange={event=>{setCategory(event.target.value);edit();}}>{(restoring?['解除限制','误操作恢复','其他']:['安全风险','长期不用','违规处理','其他']).map(item=><option key={item}>{item}</option>)}</select></label>
      <label>处理备注<textarea value={reason} maxLength={400} disabled={busy} required={category==='其他'} onChange={event=>{setReason(event.target.value);edit();}}/></label>
      {!restoring&&<label className="account-confirm-check"><input type="checkbox" checked={takeover} disabled={busy} onChange={event=>{setTakeover(event.target.checked);edit();}}/>若该用户是最后一名企业管理员，确认停用并进入待接管</label>}
      {error&&<p role="alert">{error}</p>}
      <button type="submit" className={'btn outline'+(restoring?'':' account-danger')} disabled={busy||(auth?.mode==='server'&&(impact.isPending||!!impact.error))}>{restoring?<ShieldCheck size={15}/>:<Ban size={15}/>} {busy?'处理中':restoring?'确认恢复并允许访问':'确认停用账号'}</button>
    </form>{toast}
  </AccountActionDialog>;
}
