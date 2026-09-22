import { useState } from 'react';
import { useAuthSession } from '../../features/auth/auth-session';

export function ServerLogin() {
  const { status, session, error, login } = useAuthSession();
  const [email, setEmail] = useState('admin@longdao.local');
  const [password, setPassword] = useState('admin123');
  const [showPassword, setShowPassword] = useState(false);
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
      <section className="login-intro" aria-label="平台介绍">
        <span className="login-intro-eyebrow">SMART COMMERCE PLATFORM</span>
        <h1>智能带货与营销运营平台</h1>
        <p>面向电商企业打造的一体化智能带货平台，贯通商品选品、短视频内容、裂变创作、广告投放、营销分析及经营看板，以数据与AI驱动运营决策，提升商品转化与整体经营效率。</p>
      </section>

      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand-mark" aria-hidden="true">龙</div>
        <div className="login-heading">
          <span>LONGDAO COMMERCE</span>
          <h2 id="login-title">登录龙道智能带货平台</h2>
          <p>登录后进入智能带货工作台</p>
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
            <span className="login-password-field">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="请输入登录密码"
                autoComplete="current-password"
                required
                data-testid="login.password"
              />
              <button
                className="password-toggle"
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                title={showPassword ? '隐藏密码' : '显示密码'}
              >
                <svg className="password-toggle-icon" viewBox="0 0 24 24" aria-hidden="true">
                  {showPassword ? (
                    <>
                      <path d="M2.1 12s3.3-6 9.9-6c2.1 0 3.9.6 5.4 1.5" />
                      <path d="M21.9 12s-3.3 6-9.9 6c-2.1 0-3.9-.6-5.4-1.5" />
                      <path d="m4 4 16 16" />
                      <circle cx="12" cy="12" r="2.6" />
                    </>
                  ) : (
                    <>
                      <path d="M2.1 12S5.4 6 12 6s9.9 6 9.9 6-3.3 6-9.9 6-9.9-6-9.9-6Z" />
                      <circle cx="12" cy="12" r="2.6" />
                    </>
                  )}
                </svg>
              </button>
            </span>
          </label>
          {error && <div className="login-error" role="alert">{error}</div>}
          <button className="btn primary login-submit" type="submit" disabled={submitting} data-testid="login.submit">
            {submitting ? '登录中…' : '登录'}
          </button>
        </form>

        <p className="login-footer">数据安全连接 · 智能带货与营销运营平台</p>
        {session && <p className="muted">当前已登录：{session.displayName}（{session.email}）</p>}
      </section>
    </main>
  );
}

