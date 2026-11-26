import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useFailureState } from '../../app/useFailureFeedback';
import { Mail, PlugZap, Save } from 'lucide-react';
import { settingsClient, type SmtpCheckResult, type SmtpSettingsInput, type SmtpSettingsSnapshot } from '../../services/settings-client';
import './SmtpSettingsPanel.css';

function draftFrom(config: SmtpSettingsSnapshot): SmtpSettingsInput {
  return { host: config.host, port: config.port, secure: config.secure, username: config.username,
    sender: config.sender, senderName: config.senderName, replyTo: config.replyTo, password: '' };
}

function CheckStatus({ label, result, pending = false }: { label: string; result?: SmtpCheckResult | null; pending?: boolean }) {
  const text = pending ? '待保存后测试' : !result ? '未测试' : result.status === 'passed' ? '已通过' : '未通过';
  return <div><dt>{label}</dt><dd data-state={pending ? 'pending' : result?.status ?? 'pending'}>{text}
    {!pending && result && <time dateTime={result.checkedAt}>{new Date(result.checkedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</time>}
  </dd></div>;
}

export function SmtpSettingsPanel({ notify }: { notify(message: string): void }) {
  const [config, setConfig] = useState<SmtpSettingsSnapshot>();
  const [draft, setDraft] = useState<SmtpSettingsInput>();
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<'save' | 'verify' | 'send' | null>(null);
  const [to, setTo] = useState('');
  const [error, reportError] = useFailureState('邮箱操作');
  const alive = useRef(false);
  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    reportError('');
    try {
      const value = await settingsClient.getSmtp();
      if (!alive.current) return;
      setConfig(value);
      setDraft(draftFrom(value));
    } catch (cause) { if (alive.current) { setLoadError(true); reportError(cause); } }
    finally { if (alive.current) setLoading(false); }
  }, [reportError]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load]);

  if (loading) return <div className="smtp-loading" role="status">正在加载邮箱配置...</div>;
  if (loadError || !draft || !config) return <div className="smtp-loading" role="alert">邮箱配置加载失败<button type="button" className="btn outline" onClick={() => void load()}>重新加载</button></div>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(draftFrom(config));
  const busy = action !== null;
  const update = (key: keyof SmtpSettingsInput, value: string | number | boolean) => setDraft({ ...draft, [key]: value });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setAction('save');
    reportError('');
    try {
      const value = await settingsClient.saveSmtp({ ...draft, password: draft.password?.trim() || undefined });
      if (!alive.current) return;
      setConfig(value);
      setDraft(draftFrom(value));
      notify('邮箱配置已保存');
    } catch (cause) { if (alive.current) reportError(cause); }
    finally { if (alive.current) setAction(null); }
  };
  const test = async (mode: 'verify' | 'send') => {
    setAction(mode);
    reportError('');
    try {
      const result = mode === 'verify' ? await settingsClient.verifySmtp() : await settingsClient.testSmtp(to.trim());
      if (alive.current) {
        if (result.checks) setConfig(current => current ? { ...current, checks: result.checks } : current);
        notify(result.message);
      }
    } catch (cause) {
      if (alive.current) {
        reportError(cause);
        try {
          const latest = await settingsClient.getSmtp();
          if (alive.current) setConfig(current => current ? { ...current, checks: latest.checks } : current);
        } catch { /* Keep the primary action error visible if refreshing also fails. */ }
      }
    }
    finally { if (alive.current) setAction(null); }
  };

  return <div className="smtp-settings-panel">
    {error && <p className="form-error" role="alert">{error}</p>}
    <dl className="smtp-status" aria-label="邮箱服务状态">
      <div><dt>配置完整性</dt><dd data-state={config.configuration?.complete ? 'passed' : 'pending'}>{dirty ? '有未保存更改' : !config.configuration ? '待核验' : config.configuration.complete ? '已完整' : config.configuration.passwordReadable ? '待补齐' : '密码读取异常'}</dd></div>
      <CheckStatus label="SMTP 连接" result={config.checks?.connection} pending={dirty} />
      <CheckStatus label="测试邮件提交" result={config.checks?.testEmail} pending={dirty} />
    </dl>
    <section className="smtp-card" aria-labelledby="smtp-config-title">
      <header className="smtp-card-header">
        <div><h3 id="smtp-config-title">SMTP 设置</h3><p>配置用于发送验证码的邮件服务</p></div>
        <button type="button" className="btn outline" disabled={busy || dirty} title={dirty ? '请先保存配置' : '验证已保存的 SMTP 连接'} onClick={() => void test('verify')}><PlugZap size={15} aria-hidden="true" />{action === 'verify' ? '连接中...' : '测试连接'}</button>
      </header>
      <form onSubmit={save}>
        <fieldset className="smtp-fields" disabled={busy}>
          <div className="smtp-field-grid">
            <label htmlFor="smtp-host"><span>SMTP 主机</span><input id="smtp-host" required maxLength={255} value={draft.host} onChange={e => update('host', e.target.value)} /></label>
            <label htmlFor="smtp-port"><span>SMTP 端口</span><input id="smtp-port" required type="number" min={1} max={65535} value={draft.port || ''} onChange={e => update('port', Number(e.target.value))} /></label>
            <label htmlFor="smtp-username"><span>SMTP 用户名</span><input id="smtp-username" autoComplete="off" maxLength={254} value={draft.username} onChange={e => update('username', e.target.value)} /></label>
            <div className="smtp-password-field"><label htmlFor="smtp-password"><span>SMTP 密码</span><input id="smtp-password" type="password" autoComplete="new-password" maxLength={2000} aria-describedby="smtp-password-help" placeholder={config.password.configured ? '********' : '请输入 SMTP 密码或授权码'} value={draft.password ?? ''} onChange={e => update('password', e.target.value)} /></label><small id="smtp-password-help">{config.password.configured ? '密码已配置，留空以保留当前值。' : '密码或授权码将加密保存。'}</small></div>
            <label htmlFor="smtp-sender"><span>发件人邮箱</span><input id="smtp-sender" required type="email" maxLength={254} value={draft.sender} onChange={e => update('sender', e.target.value)} /></label>
            <label htmlFor="smtp-sender-name"><span>发件人名称</span><input id="smtp-sender-name" maxLength={100} value={draft.senderName} onChange={e => update('senderName', e.target.value)} /></label>
          </div>
          <label className="smtp-tls-row" htmlFor="smtp-secure"><span><strong>使用 TLS</strong><small>为 SMTP 连接启用 TLS 加密</small></span><input id="smtp-secure" className="smtp-toggle" type="checkbox" role="switch" checked={draft.secure} onChange={e => update('secure', e.target.checked)} /></label>
        </fieldset>
        <footer className="smtp-save-row"><small>{dirty ? '有未保存的更改' : config.source === 'environment' ? '当前配置来源：服务端环境变量' : '当前配置来源：后台设置'}</small><button type="submit" className="btn primary" disabled={busy}><Save size={15} aria-hidden="true" />{action === 'save' ? '保存中...' : '保存邮箱配置'}</button></footer>
      </form>
    </section>
    <section className="smtp-card" aria-labelledby="smtp-test-title">
      <header className="smtp-card-header"><div><h3 id="smtp-test-title">发送测试邮件</h3><p>发送测试邮件以验证 SMTP 配置</p></div></header>
      <form className="smtp-test-form" onSubmit={event => { event.preventDefault(); void test('send'); }}>
        <label htmlFor="smtp-to"><span>收件人邮箱</span><input id="smtp-to" required type="email" maxLength={254} placeholder="test@example.com" value={to} onChange={e => setTo(e.target.value)} disabled={busy} /></label>
        <button type="submit" className="btn outline" disabled={busy || dirty || !to.trim()} title={dirty ? '请先保存配置' : undefined}><Mail size={15} aria-hidden="true" />{action === 'send' ? '发送中...' : '发送测试邮件'}</button>
      </form>
    </section>
  </div>;
}
