import { useState } from 'react';
import { useAuthSession } from '../../features/auth/auth-session';

export function ServerLogin() {
  const { status, session, error, login } = useAuthSession();
  const [email, setEmail] = useState('admin@longdao.local');
  const [password, setPassword] = useState('password');
  const [submitting, setSubmitting] = useState(false);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    login(email.trim(), password)
      .catch(() => undefined)
      .finally(() => setSubmitting(false));
  };

  if (status === 'checking') {
    return (
      <main className="login-page" aria-busy="true">
        <section className="login-card login-card-loading" aria-label="正在连接服务">
          <div className="login-brand-mark" aria-hidden="true">龙</div>
          <div className="login-heading">
            <span>LONGDAO COMMERCE</span>
            <h1>正在连接服务</h1>
            <p>正在校验登录会话，请稍候…</p>
          </div>
          <div className="login-loading-bar" aria-hidden="true"><i /></div>
        </section>
      </main>
    );
  }

  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand-mark" aria-hidden="true">龙</div>
        <div className="login-heading">
          <span>LONGDAO COMMERCE</span>
          <h1 id="login-title">登录龙道智能带货平台</h1>
          <p>管理员登录后进入智能带货工作台</p>
        </div>

        <form className="login-form" onSubmit={submit}>
          <label>
            <span>邮箱</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="请输入管理员邮箱"
              autoComplete="username"
              required
              data-testid="login.email"
            />
          </label>
          <label>
            <span>密码</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="请输入登录密码"
              autoComplete="current-password"
              required
              data-testid="login.password"
            />
          </label>
          {error && <div className="login-error" role="alert">{error}</div>}
          <button className="btn primary login-submit" type="submit" disabled={submitting} data-testid="login.submit">
            {submitting ? '登录中…' : '登录'}
          </button>
        </form>

        <p className="login-footer">数据安全连接 · 龙道智能带货平台</p>
        {session && <p className="muted">当前已登录：{session.displayName}（{session.email}）</p>}
      </section>
    </main>
  );
}
