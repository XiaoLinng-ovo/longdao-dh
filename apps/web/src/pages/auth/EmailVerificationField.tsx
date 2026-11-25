import { useEffect, useId, useState } from 'react';
import { Send } from 'lucide-react';
import { authRequest } from '../../services/enterprise-api';

export function EmailVerificationField({ path, email, value, onChange, disabled = false, privateRecipient = false, invitationCode }: {
  path: 'email' | 'password' | 'forgot-password' | 'enterprise'; email: string; value: string; invitationCode?: string;
  onChange(value: string): void; disabled?: boolean; privateRecipient?: boolean;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setRemaining(value => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [remaining]);
  async function send() {
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await authRequest<{retryAfterSeconds:number}>(`${path}/email-code`, path === 'enterprise' ? {code:invitationCode} : path === 'password' ? {} : {email:email.trim()});
      setRemaining(result.retryAfterSeconds);
      setNotice(privateRecipient ? '若该邮箱已注册，验证码将发送至该邮箱' : '验证码已发送，请查收邮箱');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '验证码发送失败'); }
    finally { setBusy(false); }
  }
  return <div className="account-verification wide">
    <label htmlFor={id}>邮箱验证码</label>
    <div className="account-code-row">
      <input id={id} value={value} onChange={event => onChange(event.target.value.replace(/\D/g, '').slice(0, 6))}
        inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} disabled={disabled} placeholder="6 位验证码" aria-describedby={error || notice ? `${id}-notice` : undefined}/>
      <button className="btn outline" type="button" disabled={disabled || busy || remaining > 0 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())} onClick={() => void send()}>
        <Send size={15}/>{busy ? '发送中' : remaining > 0 ? `${remaining} 秒后重发` : '发送验证码'}
      </button>
    </div>
    {(error || notice) && <p id={`${id}-notice`} className="account-notice" role={error ? 'alert' : 'status'}>{error || notice}</p>}
  </div>;
}
