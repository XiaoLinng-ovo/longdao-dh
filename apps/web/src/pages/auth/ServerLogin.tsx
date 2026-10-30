import { OperationProgress } from '../../components/OperationProgress';
import { useState } from 'react';
import { useAuthSession } from '../../features/auth/auth-session';

type AuthMode = 'login' | 'register';

export function ServerLogin() {
  const { status, session, error, clearError, login, register } = useAuthSession();
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setFormError('');
    clearError();
    if (nextMode === 'login') {
      setDisplayName('');
      setWorkspaceName('');
      setConfirmPassword('');
      setEmail('');
      setPassword('');
    } else {
      setEmail('');
      setPassword('');
      setConfirmPassword('');
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setFormError('');

    if (mode === 'register') {
      if (password.length < 8) {
        setFormError('密码至少需要 8 位');
        return;
      }
      if (password !== confirmPassword) {
        setFormError('两次输入的密码不一致');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'register') {
        await register({
          email: email.trim(),
          password,
          displayName: displayName.trim() || undefined,
          workspaceName: workspaceName.trim() || undefined,
        });
      } else {
        await login(email.trim(), password);
      }
    } catch {
      // AuthSessionProvider exposes the server error below the form.
    } finally {
      setSubmitting(false);
    }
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
          <OperationProgress title="正在校验登录会话" />
        </section>
      </main>
    );
  }

  const isRegister = mode === 'register';
  const visibleError = formError || error;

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
          <h2 id="login-title">{isRegister ? '注册龙道智能带货平台' : '登录龙道智能带货平台'}</h2>
          <p>{isRegister ? '创建账号后即可进入智能带货工作台' : '登录后进入智能带货工作台'}</p>
        </div>

        <div className="login-mode-switch" role="tablist" aria-label="登录方式">
          <button type="button" className={!isRegister ? 'active' : ''} role="tab" aria-selected={!isRegister} onClick={() => switchMode('login')}>登录</button>
          <button type="button" className={isRegister ? 'active' : ''} role="tab" aria-selected={isRegister} onClick={() => switchMode('register')}>注册</button>
        </div>

        <form className="login-form" onSubmit={submit}>
          <OperationProgress active={submitting} title={isRegister ? '正在创建账号' : '正在登录'} />
          {isRegister && (
            <>
              <label>
                <span>显示名称</span>
                <input
                  type="text"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="请输入姓名或团队名称"
                  autoComplete="name"
                  maxLength={80}
                  data-testid="register.displayName"
                />
              </label>
              <label>
                <span>工作空间名称 <em>（可选）</em></span>
                <input
                  type="text"
                  value={workspaceName}
                  onChange={(event) => setWorkspaceName(event.target.value)}
                  placeholder="例如：我的带货团队"
                  autoComplete="organization"
                  maxLength={120}
                  data-testid="register.workspaceName"
                />
              </label>
            </>
          )}
          <label>
            <span>邮箱</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="请输入邮箱地址"
              autoComplete={isRegister ? 'email' : 'username'}
              required
              data-testid={isRegister ? 'register.email' : 'login.email'}
            />
          </label>
          <label>
            <span>密码</span>
            <span className="login-password-field">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={isRegister ? '至少 8 位密码' : '请输入登录密码'}
                autoComplete={isRegister ? 'new-password' : 'current-password'}
                required
                data-testid={isRegister ? 'register.password' : 'login.password'}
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
          {isRegister && (
            <label>
              <span>确认密码</span>
              <input
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="请再次输入密码"
                autoComplete="new-password"
                required
                data-testid="register.confirmPassword"
              />
            </label>
          )}
          {visibleError && <div className="login-error" role="alert">{visibleError}</div>}
          <button className="btn primary login-submit" type="submit" disabled={submitting} data-testid={isRegister ? 'register.submit' : 'login.submit'}>
            {submitting ? (isRegister ? '注册中…' : '登录中…') : (isRegister ? '注册并进入平台' : '登录')}
          </button>
        </form>

        <p className="login-footer">数据安全连接 · 智能带货与营销运营平台</p>
        {session && <p className="muted">当前已登录：{session.displayName}（{session.email}）</p>}
      </section>
    </main>
  );
}
