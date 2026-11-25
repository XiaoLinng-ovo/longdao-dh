import { useState } from 'react';
import { ArrowLeft, KeyRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { authRequest } from '../../services/enterprise-api';
import { useAuthSession } from '../../features/auth/auth-session';
import { EmailVerificationField } from './EmailVerificationField';
import '../enterprise/enterprise.css';
import '../enterprise/account.css';

export function ForgotPasswordPage() {
  const {session,logout} = useAuthSession();
  const [email,setEmail] = useState(''), [code,setCode] = useState(''), [password,setPassword] = useState(''), [confirm,setConfirm] = useState('');
  const [busy,setBusy] = useState(false), [error,setError] = useState(''), [done,setDone] = useState(false);
  return <main className="account-recovery"><header><h1>找回密码</h1><Link to="/"><ArrowLeft size={16}/>返回登录</Link></header>
    {done ? <section role="status"><h2>密码已重置</h2><p>请使用新密码重新登录。</p><Link to="/">返回登录</Link></section> : <form className="enterprise-form" onSubmit={event => {
      event.preventDefault();setError('');
      if (password !== confirm) {setError('两次输入的密码不一致');return;}
      setBusy(true);
      void authRequest('forgot-password',{email:email.trim(),verificationCode:code,newPassword:password}).then(async () => {
        setPassword('');setConfirm('');setCode('');setDone(true);
        if (session) await logout().catch(() => undefined);
      }).catch(cause => setError(cause instanceof Error ? cause.message : '密码重置失败')).finally(() => setBusy(false));
    }}>
      <label>绑定邮箱<input type="email" required maxLength={254} autoComplete="email" value={email} onChange={event => {setEmail(event.target.value);setCode('');}} disabled={busy}/></label>
      <EmailVerificationField path="forgot-password" email={email} value={code} onChange={setCode} disabled={busy} privateRecipient/>
      <label>新密码<input type="password" required minLength={12} maxLength={1024} autoComplete="new-password" placeholder="至少 12 位" value={password} onChange={event => setPassword(event.target.value)} disabled={busy}/></label>
      <label>确认新密码<input type="password" required minLength={12} maxLength={1024} autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} disabled={busy}/></label>
      {error && <p className="enterprise-message" role="alert">{error}</p>}
      <button className="btn primary" disabled={busy || code.length !== 6}><KeyRound size={16}/>{busy ? '重置中' : '验证并重置密码'}</button>
    </form>}
  </main>;
}
