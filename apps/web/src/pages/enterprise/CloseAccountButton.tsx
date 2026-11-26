import { useState } from 'react';
import './account.css';
import './enterprise.css';
import { UserRoundX, Send } from 'lucide-react';
import { AuthRequestError, authRequest } from '../../services/enterprise-api';
import { AccountClosureProgress, type ClosureProgress } from '../../components/AccountClosureProgress';
import { AccountActionDialog } from '../../components/AccountActionDialog';
import { useAccountFeedback } from '../../components/useAccountFeedback';
import { SESSION_CHANGE_KEY } from '../../features/auth/auth-session';

type Preview={enabled:boolean;canClose:boolean;blockers:Array<{code:string;message:string;workspaceId?:string}>;tasks:{queued:number;running:number}};

export function CloseAccountButton({email,initialPassword='',externalPreview}:{email:string;initialPassword?:string;externalPreview?:Preview}) {
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[preview,setPreview]=useState<Preview|null>(null);
  const [password,setPassword]=useState(''),[code,setCode]=useState(''),[confirmation,setConfirmation]=useState(''),[accepted,setAccepted]=useState(false);
  const [error,setError]=useState(''),[nextSend,setNextSend]=useState(0);
  const [unconfirmed,setUnconfirmed]=useState(false);
  const [operation]=useState(()=>({commandKey:crypto.randomUUID(),resultToken:crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','')}));
  const {notify,toast}=useAccountFeedback();
  async function inspect(){
    setOpen(true);setBusy(true);setError('');setPassword(initialPassword);setCode('');setConfirmation('');setAccepted(false);setPreview(null);
    try{setPreview(externalPreview??await authRequest<Preview>('account/closure-preview',undefined,'GET'));}
    catch(cause){const text=cause instanceof Error?cause.message:'注销条件读取失败';setError(text);notify(text,true);}
    finally{setBusy(false);}
  }
  async function send(){
    setBusy(true);setError('');
    try{const result=await authRequest<{retryAfterSeconds:number}>('account/closure-verification-code',{email,currentPassword:password});setNextSend(Date.now()+result.retryAfterSeconds*1000);notify('注销验证码已发送');}
    catch(cause){const text=cause instanceof Error?cause.message:'验证码发送失败';setError(text);notify(text,true);}
    finally{setBusy(false);}
  }
  async function submit(){
    if(!accepted||confirmation!=='注销账号')return;
    setBusy(true);setError('');
    try{
      // Store the narrow result credential before submitting so a lost response remains recoverable.
      const saved=sessionStorage.getItem('longdao.account-closure');
      const receipt=saved?JSON.parse(saved):null;
      if(receipt?.resultToken){
        try{
          await authRequest('account/closure-result',receipt.id?{id:receipt.id,resultToken:receipt.resultToken}:{commandKey:receipt.commandKey,resultToken:receipt.resultToken});
          window.location.replace('/account-closure');return;
        }catch(cause){
          if(!(cause instanceof AuthRequestError)||cause.code!=='CLOSURE_NOT_FOUND')throw new Error('上次申请结果尚未确认，请先查询处理状态，暂不重复提交');
        }
      }
      setUnconfirmed(false);
      sessionStorage.setItem('longdao.account-closure',JSON.stringify(operation));
      const result=await authRequest<{id:string}>('account/closure',{email,currentPassword:password,verificationCode:code,confirmation,...operation});
      sessionStorage.setItem('longdao.account-closure',JSON.stringify({...operation,id:result.id}));
      try{localStorage.setItem(SESSION_CHANGE_KEY,crypto.randomUUID());}catch{/* Other tabs also revalidate sessions. */}
      window.location.replace('/account-closure');
    }catch(cause){setUnconfirmed(true);const text=cause instanceof Error?cause.message:'注销结果未确认，请检查申请状态后重试';setError(text);notify(text,true);}
    finally{setBusy(false);}
  }
  return <><button className="btn outline account-danger" type="button" onClick={()=>void inspect()}><UserRoundX size={16}/>注销账号</button>{!open&&toast}
    {open&&<AccountActionDialog title="注销账号" busy={busy} onClose={()=>setOpen(false)}>
      <p>注销后立即停止账号访问，个人身份资料将进入清理。企业共享资源、订阅及必要历史记录保留。开始清理后不可恢复。</p>
      {preview&&!preview.enabled&&<p role="status">账号注销暂未开放，请联系平台管理员。</p>}
      {preview?.blockers.map(item=><p key={item.code+item.workspaceId} role="alert">{item.message}</p>)}
      {preview&&!preview.canClose&&<div className="account-lifecycle-actions">{!externalPreview&&<a className="btn outline" href={preview.blockers.some(item=>item.code==='PLATFORM_HANDOVER_REQUIRED')?'/platform-admin':'/enterprise'}>去交接</a>}<button className="btn outline" disabled={busy} onClick={()=>{setBusy(true);void authRequest(externalPreview?'account/closure-assistance':'account/leave-assistance',externalPreview?{email,currentPassword:password}:{}).then(()=>notify('平台协助申请已提交')).catch(cause=>{setError(cause.message);notify(cause.message,true);}).finally(()=>setBusy(false));}}>申请平台协助</button></div>}
      {preview?.enabled&&preview.canClose&&<form className="enterprise-form" onSubmit={event=>{event.preventDefault();void submit();}}>
        <p>排队任务 {preview.tasks.queued} 项，执行中任务 {preview.tasks.running} 项。未开始任务将取消；上游已提交任务仅做安全收尾。</p>
        <label>当前密码<input type="password" value={password} onChange={event=>setPassword(event.target.value)} required maxLength={1024} autoComplete="current-password" disabled={busy}/></label>
        <label>注销验证码<div className="account-code-row"><input aria-label="注销验证码" value={code} onChange={event=>setCode(event.target.value.replace(/\D/g,'').slice(0,6))} required pattern="[0-9]{6}" inputMode="numeric" autoComplete="one-time-code" disabled={busy}/><button className="btn outline" type="button" disabled={busy||!password} onClick={()=>{if(Date.now()<nextSend){notify('请稍后重新获取验证码',true);return;}void send();}}><Send size={14}/>发送验证码</button></div></label>
        <label>输入“注销账号”确认<input value={confirmation} onChange={event=>setConfirmation(event.target.value)} required disabled={busy}/></label>
        <label className="account-confirm-check"><input type="checkbox" checked={accepted} onChange={event=>setAccepted(event.target.checked)} disabled={busy}/>我确认已了解注销影响</label>
        <button className="btn outline account-danger" type="submit" disabled={busy||!accepted||confirmation!=='注销账号'||code.length!==6}>{busy?'正在处理':'确认注销账号'}</button>
      </form>}
      {error&&<p role="alert">{error}</p>}
      {unconfirmed&&<a className="btn outline" href="/account-closure">查询申请结果</a>}
      {toast}
    </AccountActionDialog>}
  </>;
}

export function AccountClosureResult() {
  const [status,setStatus]=useState('请查询注销申请的处理状态'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [progress,setProgress]=useState<ClosureProgress|null>(null);
  const {notify,toast}=useAccountFeedback();
  async function refresh(){
    setBusy(true);setError('');
    try{
      const credentials=JSON.parse(sessionStorage.getItem('longdao.account-closure')??'null');
      if(!credentials?.resultToken)throw new Error('当前设备没有注销申请凭据，请联系平台管理员查询');
      const result=await authRequest<ClosureProgress>('account/closure-result',credentials.id?{id:credentials.id,resultToken:credentials.resultToken}:{commandKey:credentials.commandKey,resultToken:credentials.resultToken});
      setProgress(result);setStatus(result.status==='closed'?'账号关闭已完成':'账号已停止使用，注销处理中');notify('申请状态已更新');
    }catch(cause){const text=cause instanceof Error?cause.message:'申请状态读取失败';setError(text);notify(text,true);}
    finally{setBusy(false);}
  }
  return <main className="account-recovery"><header><h1>账号注销</h1></header><section><p role="status">{status}</p>{progress&&<AccountClosureProgress progress={progress}/>}<p>企业共享资源、账务和必要历史记录按独立策略保留；历史日志、第三方记录及备份不代表已全部删除。</p>{error&&<p role="alert">{error}</p>}<div className="account-lifecycle-actions"><button className="btn outline" disabled={busy} onClick={()=>void refresh()}>查询处理状态</button><a className="btn outline" href="/login">返回登录</a></div></section>{toast}</main>;
}

export function AccountClosureRequest(){
  const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[busy,setBusy]=useState(false),[preview,setPreview]=useState<Preview|null>(null),[error,setError]=useState('');
  const {notify,toast}=useAccountFeedback();
  return <main className="account-recovery"><header><h1>申请注销账号</h1><a href="/">返回登录</a></header><form className="enterprise-form" onSubmit={event=>{
    event.preventDefault();setBusy(true);setError('');setPreview(null);
    void authRequest<Preview>('account/closure-preview',{email,currentPassword:password}).then(setPreview).catch(cause=>{setError(cause.message);notify(cause.message,true);}).finally(()=>setBusy(false));
  }}><label>账号邮箱<input type="email" value={email} onChange={event=>{setEmail(event.target.value);setPreview(null);}} required autoComplete="email"/></label><label>当前密码<input type="password" value={password} onChange={event=>{setPassword(event.target.value);setPreview(null);}} required autoComplete="current-password" maxLength={1024}/></label><button className="btn outline" disabled={busy}>验证账号并检查注销条件</button>{error&&<p role="alert">{error}</p>}</form>{preview&&<section><CloseAccountButton key={email} email={email} initialPassword={password} externalPreview={preview}/></section>}{toast}</main>;
}
