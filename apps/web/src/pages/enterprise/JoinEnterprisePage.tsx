import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, LogIn, LogOut, Search } from 'lucide-react';
import { AuthEntryLayout } from '../auth/AuthEntryLayout';
import { useAuthSession } from '../../features/auth/auth-session';
import { authRequest, parseInvitationCode, type InvitationPreview } from '../../services/enterprise-api';
import { dateTime } from '../../services/billing-api';
import { WORKFLOW_STORAGE_KEY } from '../../app/types';
import { EmailVerificationField } from '../auth/EmailVerificationField';
import './enterprise.css';
import './account.css';

const statusMessage={accepted:'邀请已被接受，请直接登录企业账号',expired:'邀请已过期，请联系企业管理员重新邀请',revoked:'邀请已撤销，请向企业管理员索取新邀请',suspended:'企业已停用，请联系企业管理员'};
const statusLabel={pending:'待接受',accepted:'已接受',expired:'已过期',revoked:'已撤销',suspended:'企业已停用'};

export function JoinEnterprisePage() {
  const { status, session }=useAuthSession();
  const [input,setInput]=useState(()=>new URLSearchParams(window.location.hash.slice(1)).get('code')??'');
  const [code,setCode]=useState(()=>parseInvitationCode(input));
  const [loginEmail,setLoginEmail]=useState('');
  const [name,setName]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState('');
  const [verificationCode,setVerificationCode]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [transferConfirmed,setTransferConfirmed]=useState(false);
  useEffect(()=>{setTransferConfirmed(false);setVerificationCode('');},[code,session?.id]);
  const preview=useQuery({
    queryKey:['enterprise-invitation-preview',code,session?.id],
    queryFn:()=>authRequest<InvitationPreview>('enterprise/preview',{code}),
    enabled:Boolean(code)&&status!=='checking',retry:false,gcTime:0,refetchOnWindowFocus:false,
  });
  useEffect(()=>{
    const update=()=>{const value=new URLSearchParams(window.location.hash.slice(1)).get('code')??'';setInput(value);setCode(parseInvitationCode(value));setPassword('');setConfirm('');setError('');};
    window.addEventListener('hashchange',update);
    return ()=>window.removeEventListener('hashchange',update);
  },[]);
  const data=preview.data;
  const mismatch=Boolean(data?.sessionEmail&&!data.sessionMatches);
  const blocked=Boolean(data?.platformAccount);
  const needsTransfer=Boolean(data?.accountConflict);
  const canAccept=Boolean(data?.status==='pending'&&!mismatch&&!blocked&&(data.accountMode!=='authenticated'||data.sessionMatches));
  const isNew=data?.accountMode==='new';
  async function switchAccount() {
    setBusy(true);setError('');
    try {
      await authRequest('logout',{});
      try { window.localStorage.removeItem(WORKFLOW_STORAGE_KEY); } catch { /* Storage may be disabled. */ }
      // Replacing an identical URL does not reload the document.
      window.history.replaceState(null,'','/join-enterprise#'+new URLSearchParams({code}));
      window.location.reload();
    } catch(cause) {setError(cause instanceof Error?cause.message:'退出失败');setBusy(false);}
  }
  async function loginForInvitation() {
    if(busy)return;
    setBusy(true);setError('');
    try {
      await authRequest('login',{email:loginEmail.trim(),password});
      window.history.replaceState(null,'','/join-enterprise#'+new URLSearchParams({code}));
      window.location.reload();
    } catch(cause) {setError(cause instanceof Error?cause.message:'登录失败');setBusy(false);}
  }
  async function accept() {
    if(!data||!canAccept||busy)return;
    if(needsTransfer&&!transferConfirmed){setError('请先确认退出原企业并加入新企业');return;}
    if(isNew&&password!==confirm){setError('两次密码不一致');return;}
    setBusy(true);setError('');
    try {
      await authRequest('enterprise/accept',{code,...(!data.sessionMatches||isNew?{password}:{}),...(isNew?{verificationCode}:{}),...(isNew&&name.trim()?{displayName:name.trim()}:{}),...(needsTransfer?{confirmTransfer:true}:{})});
      if (!data.sessionMatches||needsTransfer) {
        try { window.localStorage.removeItem(WORKFLOW_STORAGE_KEY); } catch { /* Storage may be disabled. */ }
      }
      window.location.replace('/');
    } catch(cause) {setError(cause instanceof Error?cause.message:'加入失败');setBusy(false);}
  }
  return <AuthEntryLayout active="join" title="加入企业" description="接受企业邀请，加入团队工作空间">
    <div className="enterprise-page enterprise-join-content">
    {session&&<a className="enterprise-back" href="/"><ArrowLeft size={16} aria-hidden="true"/>返回工作台</a>}
    <form className="enterprise-form" onSubmit={event=>{event.preventDefault();const parsed=parseInvitationCode(input);setError('');setPassword('');setConfirm('');if(!parsed){setCode('');setError('请输入完整邀请链接或有效邀请码');return;}if(parsed===code)void preview.refetch();else setCode(parsed);}}>
      <label className="wide">邀请链接或邀请码<input autoComplete="off" spellCheck={false} required maxLength={2048} placeholder="粘贴邀请链接或输入邀请码" value={input} onChange={event=>{setInput(event.target.value);setCode('');setPassword('');setConfirm('');setError('');}} disabled={busy}/></label>
      <button className="btn primary login-submit wide" disabled={busy||preview.isFetching||status==='checking'}><Search size={16} aria-hidden="true"/>{preview.isFetching?'正在验证':'验证邀请'}</button>
    </form>
    {code&&preview.isFetching&&<p role="status">正在读取邀请信息</p>}
    {preview.error&&code&&<p className="enterprise-message" role="alert">{preview.error.message}</p>}
    {data&&code&&!preview.isFetching&&<>
      <section className="enterprise-section enterprise-invitation-details" aria-label="邀请信息"><h3>{data.enterpriseName}</h3><dl>
        <div><dt>邀请邮箱</dt><dd>{data.email??'不限邮箱'}</dd></div><div><dt>加入身份</dt><dd>{data.role==='tenant_admin'?'企业管理员':'员工'}</dd></div>
        <div><dt>邀请状态</dt><dd>{statusLabel[data.status]}</dd></div>
        <div><dt>有效期至</dt><dd>{dateTime(data.expiresAt)}</dd></div>
      </dl></section>
      {data.alreadyMember?<><p className="enterprise-message" role="status">你已是该企业成员，无需重复加入</p><a className="btn primary" href="/"><LogIn size={16}/>进入企业</a></>:<>
        {data.status!=='pending'&&<p className="enterprise-message" role="alert">{statusMessage[data.status]}</p>}
        {mismatch&&<div className="enterprise-join-notice"><p>当前登录：{data.sessionEmail}</p><p>邀请仅限 {data.email} 接受，请先退出当前账号。</p><button className="btn outline" disabled={busy} onClick={()=>void switchAccount()}><LogOut size={16}/>退出并切换账号</button></div>}
        {blocked&&<p className="enterprise-message" role="alert">平台管理员账号不能加入企业，请使用企业账号</p>}
        {data.status==='pending'&&data.accountMode==='authenticated'&&!data.sessionMatches&&<form className="enterprise-form" onSubmit={event=>{event.preventDefault();void loginForInvitation();}}>
          <label className="wide">登录邮箱<input type="email" autoComplete="username" required value={loginEmail} onChange={event=>setLoginEmail(event.target.value)} disabled={busy}/></label>
          <label className="wide">登录密码<input type="password" autoComplete="current-password" required value={password} onChange={event=>setPassword(event.target.value)} disabled={busy}/></label>
          <button className="btn primary wide" disabled={busy}><LogIn size={16}/>{busy?'正在登录':'登录并查看邀请'}</button>
        </form>}
        {canAccept&&<form className="enterprise-form" onSubmit={event=>{event.preventDefault();void accept();}}>
          {data.sessionMatches&&!isNew?<p className="wide">以 {data.sessionEmail??data.email} 接受邀请</p>:<>
            {isNew&&<label className="wide">姓名<input autoComplete="name" required maxLength={160} value={name} onChange={event=>setName(event.target.value)} disabled={busy}/></label>}
            {isNew&&<EmailVerificationField key={code} path="enterprise" email={data.email??''} invitationCode={code} value={verificationCode} onChange={setVerificationCode} disabled={busy}/>}
            <label className="wide">{isNew?'设置密码（至少 12 位）':'原登录密码'}<input type="password" required minLength={isNew?12:1} maxLength={1024} autoComplete={isNew?'new-password':'current-password'} value={password} onChange={event=>setPassword(event.target.value)} disabled={busy}/></label>
            {isNew&&<label className="wide">确认密码<input type="password" required minLength={12} maxLength={1024} autoComplete="new-password" value={confirm} onChange={event=>setConfirm(event.target.value)} disabled={busy}/></label>}
          </>}
          {needsTransfer&&<div className="enterprise-join-notice wide">
            <p>此账号已加入其他企业。转入后将失去原企业的访问权限，原有数据、任务和订阅仍保留在原企业，不会迁移或删除。</p>
            <p>如果原企业只有你一名成员，且你是有效管理员，接受邀请后将自动解散并停用原企业，同时撤销其未使用的邀请。</p>
            <p>如果原企业还有其他成员，企业将继续保留；若你是唯一有效管理员或订阅负责人，请先在原企业的“企业设置”中完成管理交接，再接受邀请。已停用但尚未移除的成员也计入其他成员。</p>
            <label className="check"><input type="checkbox" required checked={transferConfirmed} onChange={event=>setTransferConfirmed(event.target.checked)} disabled={busy}/><span>我确认退出原企业并加入「{data.enterpriseName}」，同意按上述规则停用仅有我一人的原企业</span></label>
          </div>}
          <button className="btn primary wide" disabled={busy||(needsTransfer&&!transferConfirmed)}><LogIn size={16}/>{busy?'正在加入':needsTransfer?'退出原企业并加入新企业':isNew&&!data.sessionMatches?'创建账号并加入企业':'接受邀请并加入企业'}</button>
        </form>}
      </>}
    </>}
    {error&&<p className="enterprise-message" role="alert">{error}</p>}
    </div>
  </AuthEntryLayout>;
}
