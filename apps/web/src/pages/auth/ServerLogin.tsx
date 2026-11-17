import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState } from 'react';
import { Eye, EyeOff, Send } from 'lucide-react';
import { useAuthSession } from '../../features/auth/auth-session';

type AuthMode = 'login' | 'register';

export function ServerLogin() {
  const { status, session, error, clearError, login, sendRegistrationEmailCode, register } = useAuthSession();
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [invitationCode, setInvitationCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [codeCountdown, setCodeCountdown] = useState(0);
  const [codeNotice, setCodeNotice] = useState('');
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (codeCountdown <= 0) return;
    const timer = window.setTimeout(() => setCodeCountdown((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [codeCountdown]);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setFormError('');
    clearError();
    if (nextMode === 'login') {
      setDisplayName('');
      setWorkspaceName('');
      setInvitationCode('');
      setConfirmPassword('');
      setVerificationCode('');
      setCodeCountdown(0);
      setCodeNotice('');
      setEmail('');
      setPassword('');
    } else {
      setEmail('');
      setPassword('');
      setConfirmPassword('');
      setVerificationCode('');
      setCodeCountdown(0);
      setCodeNotice('');
    }
  };

  const changeEmail = (value: string) => {
    setEmail(value);
    setVerificationCode('');
    setCodeCountdown(0);
    setCodeNotice('');
  };

  const sendCode = async () => {
    if (sendingCode || codeCountdown > 0) return;
    const normalizedEmail = email.trim();
    setFormError('');
    setCodeNotice('');
    clearError();
    if (!/^\S+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setFormError('请输入有效的邮箱地址');
      return;
    }

    setSendingCode(true);
    try {
      const result = await sendRegistrationEmailCode(normalizedEmail, invitationCode.trim() || undefined);
      setCodeCountdown(result.retryAfterSeconds);
      setCodeNotice(`验证码已发送，${Math.ceil(result.expiresInSeconds / 60)} 分钟内有效。`);
    } catch {
      // AuthSessionProvider exposes the server error below the form.
    } finally {
      setSendingCode(false);
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setFormError('');
    clearError();
    if (!/^\S+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setFormError('请输入有效的邮箱地址');
      return;
    }
    if (!password) {
      setFormError('请输入密码');
      return;
    }

    if (mode === 'register') {
      if (password.length < 8) {
        setFormError('密码至少需要 8 位');
        return;
      }
      if (password !== confirmPassword) {
        setFormError('两次输入的密码不一致');
        return;
      }
      if (!/^\d{6}$/.test(verificationCode)) {
        setFormError('请输入 6 位邮箱验证码');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'register') {
        await register({
          email: email.trim(),
          password,
          verificationCode,
          invitationCode: invitationCode.trim() || undefined,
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
      <section className="login-intro" aria-label="龙道智能带货平台">
        <span className="login-intro-eyebrow">SMART COMMERCE PLATFORM</span>
        <h1>龙道智能带货平台</h1>
        <p>商品选品、短视频素材筛选与裂变创作工作台。</p>
      </section>

      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand-mark" aria-hidden="true">龙</div>
        <div className="login-heading">
          <span>LONGDAO COMMERCE</span>
          <h2 id="login-title">{isRegister ? '创建账户' : '欢迎回来'}</h2>
          <p>{isRegister ? '填写信息以创建工作账户' : '使用工作邮箱登录'}</p>
        </div>

        <div className="login-mode-switch" role="tablist" aria-label="登录方式">
          <button type="button" className={!isRegister ? 'active' : ''} role="tab" aria-selected={!isRegister} onClick={() => switchMode('login')}>登录</button>
          <button type="button" className={isRegister ? 'active' : ''} role="tab" aria-selected={isRegister} onClick={() => switchMode('register')}>注册</button>
        </div>

        <form className="login-form" noValidate onSubmit={submit} onChange={() => { setFormError(''); clearError(); }}>
          <OperationProgress active={submitting} title={isRegister ? '正在创建账号' : '正在登录'} />
          {isRegister && (
            <>
              <label>
                <span>邀请码 <em>（如已启用）</em></span>
                <input
                  type="text"
                  value={invitationCode}
                  onChange={(event) => {
                    setInvitationCode(event.target.value);
                    setVerificationCode('');
                    setCodeCountdown(0);
                    setCodeNotice('');
                  }}
                  placeholder="请输入注册邀请码"
                  autoComplete="off"
                  maxLength={200}
                  data-testid="register.invitationCode"
                />
              </label>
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
              onChange={(event) => changeEmail(event.target.value)}
              placeholder="请输入邮箱地址"
              autoComplete={isRegister ? 'email' : 'username'}
              required
              data-testid={isRegister ? 'register.email' : 'login.email'}
            />
          </label>
          {isRegister && (
            <>
              <label>
                <span>邮箱验证码</span>
                <span className="login-verification-field">
                  <input
                    type="text"
                    value={verificationCode}
                    onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="请输入 6 位验证码"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    data-testid="register.verificationCode"
                  />
                  <button
                    className="login-code-button"
                    type="button"
                    onClick={sendCode}
                    disabled={sendingCode || codeCountdown > 0}
                    data-testid="register.sendCode"
                  >
                    <Send size={15} aria-hidden="true" />
                    {sendingCode ? '发送中…' : codeCountdown > 0 ? `${codeCountdown} 秒后重发` : '发送验证码'}
                  </button>
                </span>
              </label>
              {codeNotice && <div className="login-code-notice" role="status" data-testid="register.codeNotice">{codeNotice}</div>}
            </>
          )}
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
                {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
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

        <p className="login-footer">龙道智能带货平台</p>
        {session && <p className="muted">当前已登录：{session.displayName}（{session.email}）</p>}
      </section>
    </main>
  );
}
