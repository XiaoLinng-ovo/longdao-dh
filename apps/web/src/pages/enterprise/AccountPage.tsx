import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Building2, Check, KeyRound, Mail, Save, UserRound, X } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthSession } from '../../features/auth/auth-session';
import { authRequest, enterpriseRequest } from '../../services/enterprise-api';
import { EmailVerificationField } from '../auth/EmailVerificationField';
import { LeaveEnterpriseButton } from './LeaveEnterpriseButton';
import { CloseAccountButton } from './CloseAccountButton';
import { useAccountFeedback } from '../../components/useAccountFeedback';
import './enterprise.css';
import './account.css';

type Profile = { id: string; displayName: string; email: string; phone: string | null; passwordMinLength: number };
function errorMessage(cause: unknown) { return cause instanceof Error ? cause.message : '保存失败，请稍后重试'; }

type EditorProps = { profile: Profile; onSaved(profile: Partial<Profile>, notice: string): void; onBusyChange(busy: boolean): void };

type ProfileField = 'displayName' | 'phone';

function BasicInformation({ profile, field, onSaved, onBusyChange }: EditorProps & { field: ProfileField }) {
  const [value, setValue] = useState(profile[field] ?? '');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const label = field === 'displayName' ? '昵称' : '联系电话';
  return <form className="enterprise-form" aria-busy={busy} onSubmit={event => {
    event.preventDefault(); if(busy)return; setBusy(true); onBusyChange(true); setError('');
    void authRequest<Profile>('account', {[field]:value.trim()}, 'PUT').then(data => {
      onSaved(data,label+'已更新');
    }).catch(cause => setError(errorMessage(cause))).finally(() => {setBusy(false);onBusyChange(false);});
  }}>
    <label>{label}<input type={field==='phone'?'tel':'text'} value={value} onChange={event => setValue(event.target.value)} required={field==='displayName'} maxLength={field==='displayName'?80:40} autoComplete={field==='displayName'?'nickname':'tel'} disabled={busy}/></label>
    {error && <p className="enterprise-message wide" role="alert">{error}</p>}
    <div className="account-dialog-actions wide"><button className="btn primary" disabled={busy || (field==='displayName'&&!value.trim())}><Save size={16}/>{busy ? '保存中' : '保存'+label}</button></div>
  </form>;
}

function SecuritySteps({ step, labels }: { step: number; labels: [string,string] }) {
  return <ol className="account-steps" aria-label="操作进度">{labels.map((label,index)=><li key={label} aria-current={index===step?'step':undefined} className={index<step?'complete':''}><span>{index<step?<Check size={13}/>:index+1}</span>{label}</li>)}</ol>;
}

function EmailBinding({ profile, onSaved, onBusyChange }: EditorProps) {
  const [email, setEmail] = useState(''), [code, setCode] = useState(''), [password, setPassword] = useState('');
  const [step,setStep]=useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const sameEmail=email.trim().toLowerCase()===profile.email.toLowerCase();
  return <><SecuritySteps step={step} labels={['填写新邮箱','验证并更换']}/>
    <p className="account-current-email">{step===0?'当前绑定：':'验证新邮箱：'}<strong>{step===0?profile.email:email.trim()}</strong></p>
    <form className="enterprise-form" aria-busy={busy} onSubmit={event => {
      event.preventDefault();if(busy)return;setError('');
      if(step===0){if(sameEmail){setError('新邮箱不能与当前邮箱相同');return;}setStep(1);return;}
      setBusy(true);onBusyChange(true);
      void authRequest<{profile:Profile;securityNoticeSent:boolean}>('email', {email:email.trim(),verificationCode:code,currentPassword:password}, 'PUT').then(result => {
        onSaved(result.profile,result.securityNoticeSent ? '邮箱已更新，旧邮箱已发送安全通知，其他设备已退出登录' : '邮箱已更新，其他设备已退出登录；旧邮箱安全通知发送失败');
      }).catch(cause => { setError(errorMessage(cause)); setCode(''); }).finally(() => {setBusy(false);onBusyChange(false);});
    }}>
      {step===0&&<>
        <label className="wide">新邮箱<input type="email" value={email} onChange={event => {setEmail(event.target.value);setCode('');}} required maxLength={254} autoComplete="email" disabled={busy}/></label>
        <label className="wide">当前密码<input type="password" value={password} onChange={event => setPassword(event.target.value)} required maxLength={1024} autoComplete="current-password" disabled={busy}/></label>
      </>}
      <div className="wide" hidden={step!==1}><EmailVerificationField path="email" email={email} value={code} onChange={setCode} disabled={busy||step!==1||sameEmail}/></div>
      {error && <p className="enterprise-message wide" role="alert">{error}</p>}
      <div className="account-dialog-actions wide">
        {step===1&&<button className="btn outline" type="button" disabled={busy} onClick={()=>{setStep(0);setError('');}}><ArrowLeft size={16}/>上一步</button>}
        <button className="btn primary" disabled={busy||(step===0?(!email.trim()||!password||sameEmail):code.length!==6)}>{step===0?<><ArrowRight size={16}/>下一步</>:<><Mail size={16}/>{busy?'更新中':'验证并更换邮箱'}</>}</button>
      </div>
    </form>
  </>;
}

function PasswordChange({ profile, onBusyChange, onSaved }: EditorProps) {
  const [password, setPassword] = useState(''), [confirm, setConfirm] = useState(''), [code, setCode] = useState('');
  const [step,setStep]=useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <><SecuritySteps step={step} labels={['邮箱验证码','设置新密码']}/>
    <p className="account-current-email">验证邮箱：<strong>{profile.email}</strong></p>
    <form className="enterprise-form" aria-busy={busy} onSubmit={event => {
      event.preventDefault();if(busy)return;setError('');
      if(step===0){if(code.length===6)setStep(1);return;}
      if(password!==confirm){setError('两次输入的密码不一致');return;}
      setBusy(true);onBusyChange(true);
      void authRequest('password', {verificationCode:code,newPassword:password}, 'PUT').then(() => {
        onSaved({},'密码已更新，其他设备已退出登录');
      }).catch(cause => setError(errorMessage(cause))).finally(() => {setBusy(false);onBusyChange(false);});
    }}>
      <div className="wide" hidden={step!==0}><EmailVerificationField path="password" email={profile.email} value={code} onChange={setCode} disabled={busy||step!==0}/></div>
      {step===1&&<>
        <label className="wide">新密码<input autoFocus type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={profile.passwordMinLength} maxLength={1024} placeholder={'至少 '+profile.passwordMinLength+' 位'} autoComplete="new-password" disabled={busy}/></label>
        <label className="wide">确认新密码<input type="password" value={confirm} onChange={event => setConfirm(event.target.value)} required minLength={profile.passwordMinLength} maxLength={1024} autoComplete="new-password" disabled={busy}/></label>
      </>}
      {error && <p className="enterprise-message wide" role="alert">{error}</p>}
      <div className="account-dialog-actions wide">
        {step===1&&<button className="btn outline" type="button" disabled={busy} onClick={()=>{setStep(0);setError('');}}><ArrowLeft size={16}/>上一步</button>}
        <button className="btn primary" disabled={busy||code.length!==6}>{step===0?<><ArrowRight size={16}/>下一步</>:<><KeyRound size={16}/>{busy?'更新中':'验证并更新密码'}</>}</button>
      </div>
    </form>
  </>;
}

function AccountDialog({ title, busy, onClose, children }: { title: string; busy: boolean; onClose(): void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const trigger=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';
    element.showModal();
    element.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
    return () => { if (element.open) element.close(); document.body.style.overflow=overflow; if(trigger?.isConnected)trigger.focus(); };
  }, []);
  return <dialog ref={dialog} className="account-dialog" aria-labelledby="account-dialog-title" onKeyDown={event => {
    if (event.key !== 'Tab') return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),a[href],select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')).filter(element => element.getClientRects().length > 0);
    const first = controls[0], last = controls.at(-1);
    if (!first || !last) { event.preventDefault(); return; }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }} onCancel={event => {event.preventDefault();if(!busy)onClose();}} onClick={event => {if(!busy&&event.target===dialog.current){const bounds=event.currentTarget.getBoundingClientRect();if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)onClose();}}}>
    <header><h3 id="account-dialog-title">{title}</h3><button type="button" className="account-dialog-close" aria-label="关闭" title="关闭" disabled={busy} onClick={onClose}><X size={18}/></button></header>
    {children}
  </dialog>;
}

export function AccountPage() {
  const {notify,toast}=useAccountFeedback();
  useEffect(()=>{const url=new URL(window.location.href);if(url.searchParams.get('accountNotice')==='left'){notify('已退出企业');url.searchParams.delete('accountNotice');history.replaceState(null,'',url);}},[]);
  const {session,updateProfile} = useAuthSession();
  const client = useQueryClient();
  const key = ['account',session?.id];
  const account = useQuery({queryKey:key,queryFn:() => authRequest<Profile>('account',undefined,'GET'),enabled:Boolean(session)});
  const enterprise = useQuery({queryKey:['enterprise',session?.id,session?.workspaceId],queryFn:() => enterpriseRequest<{name:string}>('enterprise'),enabled:Boolean(session?.workspaceId)});
  const [editing,setEditing]=useState<ProfileField|'email'|'password'|null>(null);
  const [saving,setSaving]=useState(false),[notice,setNotice]=useState('');
  function openEditor(editor: ProfileField|'email'|'password') {setNotice('');setEditing(editor);}
  const onSaved = (patch: Partial<Profile>, message: string) => {
    const next = {...account.data!,...patch};
    client.setQueryData(key,next);
    updateProfile?.(next);
    setEditing(null);setNotice(message);
  };
  return <div className="enterprise-page enterprise-account"><h2>账户信息</h2>
    {account.isPending && <p role="status">正在读取账户信息</p>}
    {account.error && <div role="alert"><p>{account.error.message}</p><button className="btn outline" onClick={() => void account.refetch()}>重新加载</button></div>}
    {notice&&<p className="enterprise-message" role="status">{notice}</p>}
    {account.data && <section className="enterprise-section account-section"><h3><UserRound size={18}/>基本资料</h3>
      <dl className="account-overview">
        <div><dt>昵称</dt><dd>{account.data.displayName || '未设置'}</dd><button type="button" className="account-edit-link" aria-label="修改昵称" onClick={()=>openEditor('displayName')}>修改</button></div>
        <div><dt>联系电话</dt><dd>{account.data.phone || '未绑定'}</dd><button type="button" aria-label="修改联系电话" className="account-edit-link" onClick={()=>openEditor('phone')}>修改</button></div>
        <div><dt>绑定邮箱</dt><dd>{account.data.email}</dd><button type="button" className="account-edit-link" onClick={()=>openEditor('email')}>更换邮箱</button></div>
        <div><dt>登录密码</dt><dd>已设置</dd><button type="button" className="account-edit-link" onClick={()=>openEditor('password')}>修改密码</button></div>
      </dl>
    </section>}
    <section className="enterprise-section account-section"><h3><Building2 size={18}/>企业归属</h3>
      {session?.workspaceId ? <><p>{enterprise.data?.name ?? session.organizationName ?? (enterprise.isPending ? '正在读取企业信息' : '已加入企业')}</p>{enterprise.error && <p role="alert">{enterprise.error.message}</p>}<LeaveEnterpriseButton/></>
        : <><p>当前账号未归属企业{session?.role === 'platform_admin' ? '（平台管理员账号不可加入企业）' : ''}</p>{session?.role !== 'platform_admin' && <a className="btn outline" href="/join-enterprise"><Building2 size={16}/>加入企业</a>}</>}
    </section>
    {account.data&&<section className="enterprise-section account-section"><h3>账号管理</h3><CloseAccountButton email={account.data.email}/></section>}
    {toast}
    {account.data&&(editing==='displayName'||editing==='phone')&&<AccountDialog key={editing} busy={saving} title={editing==='displayName'?'修改昵称':'修改联系电话'} onClose={()=>setEditing(null)}><BasicInformation field={editing} profile={account.data} onSaved={onSaved} onBusyChange={setSaving}/></AccountDialog>}
    {account.data&&editing==='email'&&<AccountDialog busy={saving} title="更换绑定邮箱" onClose={()=>setEditing(null)}><EmailBinding profile={account.data} onSaved={onSaved} onBusyChange={setSaving}/></AccountDialog>}
    {account.data&&editing==='password'&&<AccountDialog busy={saving} title="修改登录密码" onClose={()=>setEditing(null)}><PasswordChange profile={account.data} onSaved={onSaved} onBusyChange={setSaving}/></AccountDialog>}
  </div>;
}
