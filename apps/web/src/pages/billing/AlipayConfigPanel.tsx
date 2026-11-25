import { useFailureReporter } from '../../app/useFailureFeedback';
import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, LockKeyhole, Power, RefreshCw, Save, Upload, X } from 'lucide-react';
import { useAuthSession } from '../../features/auth/auth-session';
import { billingApi, billingRequest, dateTime, type AlipayConfigInput } from '../../services/billing-api';

const blank = (): AlipayConfigInput => ({ environment: 'production', appId: '', sellerId: '', notifyUrl: '', returnUrl: '',
  keyType: 'PKCS8', mode: 'public-key', privateKey: '', alipayPublicKey: '', appCert: '', alipayPublicCert: '', alipayRootCert: '' });
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="billing-field"><span>{label}</span>{children}</label>;
}
function PemField({ label, value, onChange, secret = false }: { label: string; value: string; onChange: (value: string) => void; secret?: boolean }) {
  const [visible, setVisible] = useState(false);
  const [error, setError] = useFailureState('支付配置', true);
  return <div className="alipay-pem-field">
    <label className="billing-field"><span>{label}</span><textarea required maxLength={65536} rows={4} aria-label={label}
      className={secret && !visible ? 'alipay-masked' : ''} autoComplete="off" spellCheck={false} value={value} onChange={event => onChange(event.target.value)} /></label>
    <div className="billing-actions">
      <label className="btn outline alipay-file"><Upload size={15} />导入 PEM<input type="file" accept=".pem,.crt,.cer,.txt" aria-label={`导入${label}`} onChange={async event => {
        const file = event.target.files?.[0]; event.target.value = ''; setError(''); if (!file) return;
        if (file.size > 65536) { setError('单个文件不得超过 64 KiB'); return; }
        try { onChange(await file.text()); } catch { setError('文件读取失败'); }
      }} /></label>
      {secret && <button className="billing-icon" type="button" title={visible ? '隐藏私钥' : '显示私钥'} aria-label={visible ? '隐藏私钥' : '显示私钥'} onClick={() => setVisible(value => !value)}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>}
      <button className="billing-icon" type="button" title={`清空${label}`} aria-label={`清空${label}`} disabled={!value} onClick={() => { onChange(''); setVisible(false); }}><X size={16} /></button>
    </div>
    {error && <p role="alert" className="billing-error">{error}</p>}
  </div>;
}

export function AlipayConfigPanel() {
  const { session } = useAuthSession();
  const reportFailure = useFailureReporter('费用操作', true);
  const client = useQueryClient();
  const { data, error, isPending, isFetching, refetch } = useQuery({ queryKey: ['alipay-config', session?.id], queryFn: billingApi.alipayConfig, retry: false });
  const [form, setForm] = useState(blank);
  const [password, setPassword] = useState('');
  const [activationPassword, setActivationPassword] = useState('');
  const [version, setVersion] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [confirmation, setConfirmation] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!data) return;
    setVersion(data.activeVersion || ''); setEnabled(data.enabled);
    setForm(value => ({ ...value, environment: data.environment === 'sandbox' ? 'sandbox' : 'production' }));
  }, [data]);
  useEffect(() => {
    const clear = () => { setForm(blank()); setPassword(''); setActivationPassword(''); setConfirmation(false); };
    window.addEventListener('pagehide', clear);
    return () => window.removeEventListener('pagehide', clear);
  }, []);
  function set(field: keyof AlipayConfigInput, value: string) { setForm(current => ({ ...current, [field]: value })); }
  async function run(action: () => Promise<void>, message: string) {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setNotice(''); setFailed(false);
    try {
      await action(); setNotice(message); await refetch();
      await client.invalidateQueries({ queryKey: ['billing'] });
      await client.invalidateQueries({ queryKey: ['payment-orders'] });
    } catch (cause) { setFailed(true); setNotice(reportFailure(cause)); }
    finally { setPassword(''); setActivationPassword(''); submitting.current = false; setBusy(false); }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const config = { ...form };
      for (const key of Object.keys(config) as Array<keyof AlipayConfigInput>) {
        if (typeof config[key] === 'string') (config as Record<string, string>)[key] = config[key]!.trim();
      }
      if (config.mode === 'public-key') { delete config.appCert; delete config.alipayPublicCert; delete config.alipayRootCert; }
      else delete config.alipayPublicKey;
      await billingRequest('platform-billing/alipay-config/versions', { config, adminPassword: password });
      setForm({ ...blank(), environment: form.environment });
    }, '配置已加密保存，本地校验通过；尚未启用新版本收款。');
  }
  if (isPending) return <p role="status">正在加载支付宝接口配置…</p>;
  if (error || !data) return <div role="alert"><p>{error?.message || '配置加载失败'}</p><button className="btn outline" onClick={() => void refetch()}><RefreshCw size={15} />重试</button></div>;
  return <div className="alipay-config">
    <header className="billing-heading"><h3><LockKeyhole size={18} />支付宝接口配置</h3><button className="billing-icon" title="刷新配置状态" aria-label="刷新配置状态" disabled={isFetching || busy} onClick={() => void refetch()}><RefreshCw size={17} /></button></header>
    <p className={data.availability.enabled ? 'billing-notice' : 'billing-warning'} role="status">{data.availability.enabled ? data.availability.environment === 'sandbox' ? '沙箱支付已启用' : '正式收款已启用' : '在线收款未开放'} · {data.vaultReady ? '加密存储已就绪' : '加密存储未就绪'}</p>
    {!data.vaultReady && <p className="billing-error" role="alert">服务器尚未配置支付加密主密钥，暂不能保存或启用配置。请联系服务器管理员。</p>}
    {!data.managed && data.availability.enabled && <p className="billing-warning">当前使用服务器文件配置。切换到后台配置前，请保留原文件与证书用于处理历史订单。</p>}
    {notice && <p className={failed ? 'billing-error' : 'billing-notice'} role={failed ? 'alert' : 'status'}>{notice}</p>}
    <section className="billing-editor">
      <h3>收款设置</h3>
      <form className="billing-form" onSubmit={event => { event.preventDefault(); setConfirmation(true); setActivationPassword(''); }}>
        <Field label="使用配置版本"><select value={version} disabled={busy} onChange={event => setVersion(event.target.value)}><option value="">未选择</option>{data.versions.map(row => <option key={row.version} value={row.version}>{dateTime(row.createdAt)} · {row.version}</option>)}</select></Field>
        <label className="alipay-toggle"><input type="checkbox" checked={enabled} disabled={busy || !data.vaultReady && !enabled} onChange={event => setEnabled(event.target.checked)} />启用新订单收款</label>
        <button className="btn outline" disabled={busy || enabled && (!version || !data.vaultReady)}><Power size={15} />应用收款设置</button>
      </form>
      {data.enabled && !data.availability.enabled && <p role="alert" className="billing-error">收款开关已开启，但配置当前不可用，新付款已被阻止。请检查主密钥及配置，历史订单请勿重复付款。</p>}
      {confirmation && <form className="billing-form alipay-confirmation" onSubmit={event => { event.preventDefault(); void run(async () => {
        await billingRequest('platform-billing/alipay-config/activation', { activeVersion: version || null, enabled, revision: data.revision, adminPassword: activationPassword });
        setConfirmation(false);
      }, enabled ? '收款设置已更新，请核实商户及支付宝授权状态。' : '新订单收款已关闭，历史订单继续核验。'); }}>
        <p>{enabled ? '确认启用所选版本的新订单收款？' : '确认关闭新订单收款？'}历史订单仍使用原配置。</p>
        <Field label="确认管理员密码"><input type="password" autoComplete="off" required maxLength={256} value={activationPassword} onChange={event => setActivationPassword(event.target.value)} /></Field>
        <button className="btn primary" disabled={busy || !activationPassword}><Power size={15} />确认应用</button>
        <button className="btn outline" type="button" disabled={busy} onClick={() => { setConfirmation(false); setActivationPassword(''); }}>取消</button>
      </form>}
    </section>
    <section className="billing-editor">
      <h3>新增配置版本</h3>
      <form onSubmit={save} autoComplete="off">
        <fieldset disabled={busy || !data.vaultReady} className="alipay-fieldset">
          <div className="billing-form">
            <Field label="支付环境"><select value={form.environment} disabled><option value="production">正式环境</option><option value="sandbox">沙箱环境</option></select></Field>
            <Field label="应用 APPID"><input required inputMode="numeric" pattern="[0-9]{10,32}" maxLength={32} autoComplete="off" value={form.appId} onChange={event => set('appId', event.target.value)} /></Field>
            <Field label="商户 PID"><input required inputMode="numeric" pattern="[0-9]{10,32}" maxLength={32} autoComplete="off" value={form.sellerId} onChange={event => set('sellerId', event.target.value)} /></Field>
            <Field label="验签方式"><select value={form.mode} onChange={event => { set('mode', event.target.value); set('alipayPublicKey', ''); set('appCert', ''); set('alipayPublicCert', ''); set('alipayRootCert', ''); }}><option value="public-key">支付宝公钥</option><option value="certificate">证书模式</option></select></Field>
            <Field label="私钥格式"><select value={form.keyType} onChange={event => set('keyType', event.target.value)}><option value="PKCS8">PKCS8</option><option value="PKCS1">PKCS1</option></select></Field>
            <Field label="异步通知地址"><input type="url" required maxLength={2048} autoComplete="off" placeholder="https://域名/api/payments/alipay/notify" value={form.notifyUrl} onChange={event => set('notifyUrl', event.target.value)} /></Field>
            <Field label="付款返回地址"><input type="url" required maxLength={2048} autoComplete="off" placeholder="https://域名/billing" value={form.returnUrl} onChange={event => set('returnUrl', event.target.value)} /></Field>
          </div>
          <div className="alipay-pem-grid">
            <PemField key={`private-${notice}`} label="应用私钥（PEM）" secret value={form.privateKey} onChange={value => set('privateKey', value)} />
            {form.mode === 'public-key' ? <PemField label="支付宝公钥（PEM）" value={form.alipayPublicKey || ''} onChange={value => set('alipayPublicKey', value)} /> : <>
              <PemField label="应用公钥证书" value={form.appCert || ''} onChange={value => set('appCert', value)} />
              <PemField label="支付宝公钥证书" value={form.alipayPublicCert || ''} onChange={value => set('alipayPublicCert', value)} />
              <PemField label="支付宝根证书" value={form.alipayRootCert || ''} onChange={value => set('alipayRootCert', value)} />
            </>}
          </div>
          <div className="billing-form"><Field label="当前管理员密码"><input required type="password" maxLength={256} autoComplete="off" value={password} onChange={event => setPassword(event.target.value)} /></Field><button className="btn primary" disabled={busy || !password}><Save size={16} />校验并加密保存</button><button className="btn outline" type="button" disabled={busy} onClick={() => { setForm({ ...blank(), environment: form.environment }); setPassword(''); }}>清空填写</button></div>
        </fieldset>
      </form>
    </section>
    <section className="billing-editor"><h3>已保存版本</h3><div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>版本</th><th>保存时间</th><th>收款状态</th><th>存储状态</th></tr></thead><tbody>{data.versions.map(row => <tr key={row.id}><td>{row.version}</td><td>{dateTime(row.createdAt)}</td><td>{data.activeVersion === row.version ? data.enabled ? '当前收款版本' : '已选择 · 收款关闭' : '保留版本'}</td><td>已加密 · 内容不回显</td></tr>)}</tbody></table>{!data.versions.length && <p className="billing-empty">暂无后台配置版本</p>}</div></section>
  </div>;
}
