import { useState } from 'react';
import { LogOut } from 'lucide-react';
import { authRequest, enterpriseRequest } from '../../services/enterprise-api';
import { WORKFLOW_STORAGE_KEY } from '../../app/types';
import { AccountActionDialog } from '../../components/AccountActionDialog';
import { useAccountFeedback } from '../../components/useAccountFeedback';
import { useQueryClient } from '@tanstack/react-query';
import { SESSION_CHANGE_KEY } from '../../features/auth/auth-session';
import './account.css';

export function LeaveEnterpriseButton({ disabled = false, onBusyChange }: { disabled?: boolean; onBusyChange?(busy: boolean): void } = {}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [open,setOpen]=useState(false),[preview,setPreview]=useState<{blockers:Array<{code:string;message:string}>;tasks:{queued:number;running:number};platformIdentity:boolean;requiresPassword?:boolean}|null>(null);
  const [password,setPassword]=useState('');
  const [assistance,setAssistance]=useState('');
  const cache=useQueryClient(),{notify,toast}=useAccountFeedback();
  async function inspect() {
    setOpen(true);setBusy(true);setError('');setPreview(null);setAssistance('');setPassword('');
    try {setPreview(await enterpriseRequest('enterprise/leave-preview'));}
    catch(cause){const text=cause instanceof Error?cause.message:'退出条件读取失败';setError(text);notify(text,true);}
    finally{setBusy(false);}
  }
  async function leave() {
    if (busy || disabled || !preview || preview.blockers.length) return;
    setBusy(true); onBusyChange?.(true); setError('');
    try {
      await enterpriseRequest('enterprise/leave', preview.requiresPassword?{currentPassword:password}:{});
      try { window.localStorage.removeItem(WORKFLOW_STORAGE_KEY); } catch { /* Storage may be disabled. */ }
      await cache.cancelQueries();cache.clear();
      try{localStorage.setItem(SESSION_CHANGE_KEY,crypto.randomUUID());}catch{/* Server authentication is authoritative. */}
      window.location.replace('/account?accountNotice=left');
    } catch (cause) { const text=cause instanceof Error ? cause.message : '退出企业失败';setError(text);notify(text,true);setBusy(false); onBusyChange?.(false); }
  }
  async function assist(){
    setBusy(true);setError('');
    try{await authRequest('account/leave-assistance',{});setAssistance('平台协助申请已提交');notify('平台协助申请已提交');}
    catch(cause){const text=cause instanceof Error?cause.message:'申请提交失败';setError(text);notify(text,true);}
    finally{setBusy(false);}
  }
  return <><button type="button" className="btn outline" disabled={busy || disabled} onClick={() => void inspect()}><LogOut size={16}/>退出企业</button>{!open&&toast}
    {open&&<AccountActionDialog title={preview?.platformIdentity?'解除企业关联':'退出企业'} busy={busy} onClose={()=>setOpen(false)}>
      <p>退出后将无法访问原企业的资源、任务和订阅。历史数据保留在原企业，不会转移或删除。</p>
      {preview&&<p>排队任务 {preview.tasks.queued} 项，执行中任务 {preview.tasks.running} 项。未开始的任务将取消，已提交上游的任务保留收尾记录。</p>}
      {preview?.platformIdentity&&<p>本次只解除企业成员关系，保留平台管理员身份。</p>}
      {preview?.requiresPassword&&!preview.blockers.length&&<label className="enterprise-form">当前密码<input type="password" value={password} onChange={event=>setPassword(event.target.value)} disabled={busy} maxLength={1024} autoComplete="current-password"/></label>}
      {preview?.blockers.map(item=><p role="alert" key={item.code}>{item.message}</p>)}
      {!!preview?.blockers.length&&<div className="account-lifecycle-actions"><a className="btn outline" href="/enterprise">去企业设置交接</a><button type="button" className="btn outline" disabled={busy||!!assistance} onClick={()=>void assist()}>申请平台协助</button></div>}
      {assistance&&<p role="status">{assistance}</p>}{error&&<p role="alert">{error}</p>}
      {toast}
      <div className="account-dialog-actions"><button className="btn outline" disabled={busy} onClick={()=>setOpen(false)}>取消</button><button className="btn outline account-danger" disabled={busy||!preview||!!preview.blockers.length} onClick={()=>void leave()}>{busy?'处理中':'确认退出企业'}</button></div>
    </AccountActionDialog>}
  </>;
}
