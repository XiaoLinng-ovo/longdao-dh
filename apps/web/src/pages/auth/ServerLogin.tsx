import { useState } from 'react';
import { useAuthSession } from '../../features/auth/auth-session';

export function ServerLogin() {
  const { status, session, error, login } = useAuthSession();
  const [email, setEmail] = useState('admin@longdao.local');
  const [password, setPassword] = useState('password');
  const [submitting, setSubmitting] = useState(false);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    login(email, password)
      .catch(() => undefined)
      .finally(() => setSubmitting(false));
  };

  if (status === 'checking') return <div className="state-page"><span className="state-icon">⌛</span><h2>正在连接服务</h2><p>正在校验登录会话…</p></div>;

  return (
    <div className="state-page">
      <span className="state-icon">龙</span>
      <h2>登录龙道智能带货平台</h2>
      <p>正式服务模式需要管理员登录后才能访问业务数据。</p>
      <form className="login-form" onSubmit={submit}>
        <label>邮箱<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required data-testid="login.email" /></label>
        <label>密码<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required data-testid="login.password" /></label>
        {error && <div className="empty error" role="alert">{error}</div>}
        <button className="btn primary" type="submit" disabled={submitting} data-testid="login.submit">{submitting ? '登录中…' : '登录'}</button>
      </form>
      {session && <p className="muted">当前已登录：{session.displayName}（{session.email}）</p>}
    </div>
  );
}

