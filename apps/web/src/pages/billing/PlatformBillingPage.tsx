import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Pencil, Plus, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { useFailureReporter } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useAuthSession } from '../../features/auth/auth-session';
import { billingApi, billingRequest, billingStatus, dateTime, money, type BillingCustomer, type BillingOrder } from '../../services/billing-api';
import { PaymentOrdersPanel } from './PaymentOrdersPanel';
import { AlipayConfigPanel } from './AlipayConfigPanel';
import '../../features/billing/billing.css';

export function yuanToFen(value: string): number {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error('金额最多保留两位小数');
  const [whole, fraction = ''] = value.split('.');
  const fen = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(fen) || fen < 1 || fen > 100000000) throw new Error('金额须在 0.01 至 1,000,000 元之间');
  return fen;
}
function localDate(value?: string | null) {
  const date = value ? new Date(value) : new Date(Date.now() + 30 * 86400000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="billing-field"><span>{label}</span>{children}</label>;
}

export function PlatformBillingPage() {
  const { session, mode } = useAuthSession();
  const backPath = session?.workspaceId ? '/billing' : '/enterprises';
  const backLabel = session?.workspaceId ? '订阅中心' : '企业管理';
  const reportFailure = useFailureReporter('订阅操作', true);
  const { data, error, isPending, isFetching, refetch } = useQuery({ queryKey: ['platform-billing', session?.id, session?.workspaceId], queryFn: billingApi.platform, enabled: mode === 'server', retry: false });
  const [searchParams] = useSearchParams();
  const selectedFromLink = useRef('');
  const [tab, setTab] = useState('customers');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [customer, setCustomer] = useState<BillingCustomer | null>(null);
  const [ownerEmail, setOwnerEmail] = useState('');
  const [until, setUntil] = useState(() => localDate());
  const [accountStatus, setAccountStatus] = useState('active');
  const [order, setOrder] = useState<BillingOrder | null>(null);
  const [decision, setDecision] = useState('approved');
  const [reference, setReference] = useState('');
  const [received, setReceived] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [product, setProduct] = useState({ name: '', price: '', durationDays: '30' });
  const [reconcileId, setReconcileId] = useState('');
  const [charge, setCharge] = useState('0');
  const [reconcileNote, setReconcileNote] = useState('');

  async function run(action: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(true); setNotice(''); setFailed(false);
    try { await action(); setNotice(success); await refetch(); }
    catch (cause) { setFailed(true); setNotice(reportFailure(cause)); }
    finally { setBusy(false); }
  }
  const submit = (action: () => Promise<unknown>, success: string) => (event: FormEvent) => { event.preventDefault(); void run(action, success); };
  function editCustomer(row: BillingCustomer) {
    setCustomer(row); setOwnerEmail(row.ownerEmail ?? '');
    setUntil(localDate(row.subscriptionUntil)); setAccountStatus(row.status ?? 'active'); setNotice('');
  }
  const linkedWorkspace = searchParams.get('workspaceId') ?? '';
  useEffect(() => {
    if (!linkedWorkspace || selectedFromLink.current === linkedWorkspace) return;
    const row = data?.customers.find(value => value.workspaceId === linkedWorkspace);
    if (!row) return;
    selectedFromLink.current = linkedWorkspace;
    setCustomer(row); setOwnerEmail(row.ownerEmail ?? '');
    setUntil(localDate(row.subscriptionUntil)); setAccountStatus(row.status ?? 'active'); setNotice(''); setTab('customers');
  }, [data?.customers, linkedWorkspace]);
  if (mode !== 'server') return <p>订阅管理需要连接正式服务。</p>;
  if (isPending) return <OperationProgress title="正在加载订阅管理…" />;
  if (error || !data) return <section className="billing-page"><h2>订阅管理</h2><p role="alert">{error?.message ?? '加载失败'}</p><Link to={backPath}>返回{backLabel}</Link></section>;
  const selectedPending = data.pending.find(row => row.id === reconcileId);
  return <div className="billing-page">
    <OperationProgress active={busy} title="正在保存订阅设置" />
    <OperationProgress active={isFetching && !isPending && !busy} title="正在刷新管理数据" />
    <header className="billing-heading"><h2><ShieldCheck size={22} />订阅管理</h2><div className="billing-actions"><Link to={backPath} className="btn outline"><ArrowLeft size={16} />{backLabel}</Link><button className="billing-icon" aria-label="刷新管理数据" title="刷新管理数据" disabled={isFetching || busy} onClick={() => void refetch()}><RefreshCw size={18} /></button></div></header>
    {notice && <p className={failed ? 'billing-error' : 'billing-notice'} role={failed ? 'alert' : 'status'}>{notice}</p>}
    <div className="billing-tabs" role="tablist" aria-label="管理视图">{[['customers', '企业订阅'], ['orders', '人工到账核验'], ['payments', '支付宝与退款'], ['alipay-config', '支付宝配置'], ['catalog', '时长套餐'], ['pending', `历史待核对 ${data.pending.length}`]].map(([key, label]) => <button id={`platform-tab-${key}`} key={key} role="tab" aria-selected={tab === key} aria-controls="platform-billing-panel" onClick={() => setTab(key)}>{label}</button>)}</div>
    <section id="platform-billing-panel" role="tabpanel" aria-labelledby={`platform-tab-${tab}`}>
      {tab === 'payments' && <PaymentOrdersPanel admin />}
      {tab === 'alipay-config' && <AlipayConfigPanel />}
      {tab === 'customers' && <>
        <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>企业 / 工作区</th><th>订阅负责人</th><th>功能范围</th><th>状态</th><th>到期时间</th><th>操作</th></tr></thead><tbody>{data.customers.map(row => <tr key={row.workspaceId}><td>{row.organizationName}<small>{row.name}</small></td><td>{row.ownerEmail ?? '-'}</td><td>{row.planCode ? '全部功能' : '未开通'}</td><td>{!row.status ? '-' : row.status !== 'active' ? '已停用' : new Date(row.subscriptionUntil ?? '').getTime() <= Date.now() ? '已到期' : '使用中'}</td><td>{dateTime(row.subscriptionUntil)}</td><td><button className="billing-icon" title="配置企业订阅" aria-label={`配置 ${row.name} 的订阅`} disabled={busy} onClick={() => editCustomer(row)}><Pencil size={16} /></button></td></tr>)}</tbody></table>{!data.customers.length && <p className="billing-empty">暂无企业</p>}</div>
        {customer && <div className="billing-editor"><h3>{customer.name} · 全部功能</h3>
          <form className="billing-form" onSubmit={submit(async () => { await billingRequest('platform-billing/customers', { workspaceId: customer.workspaceId, ownerEmail: ownerEmail.trim(), planCode: 'all_features', subscriptionUntil: new Date(until).toISOString(), status: accountStatus }); }, '企业订阅已保存')}>
            <Field label="企业管理员邮箱"><input type="email" required value={ownerEmail} onChange={e => setOwnerEmail(e.target.value)} /></Field>
            <Field label="到期时间"><input type="datetime-local" required value={until} onChange={e => setUntil(e.target.value)} /></Field>
            <Field label="订阅状态"><select value={accountStatus} onChange={e => setAccountStatus(e.target.value)}><option value="active">正常</option><option value="suspended">停用</option></select></Field>
            <button className="btn primary" disabled={busy}><Save size={16} />保存订阅</button>
          </form>
        </div>}
      </>}
      {tab === 'orders' && <>
        <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>订单</th><th>企业</th><th>商品</th><th>应收金额</th><th>状态</th><th>操作</th></tr></thead><tbody>{data.orders.map(row => <tr key={row.id}><td title={row.id}>{row.id.slice(0, 8)}</td><td>{row.customerName}</td><td>{row.snapshot.name}</td><td>{money(row.snapshot.priceFen)}</td><td>{row.status === 'pending' ? '待人工核验' : billingStatus[row.status]}</td><td>{row.status === 'pending' && <button className="btn outline" disabled={busy} onClick={() => { setOrder(row); setReceived((row.snapshot.priceFen / 100).toFixed(2)); setReference(''); setReviewNote(''); setDecision('approved'); }}>核验</button>}</td></tr>)}</tbody></table>{!data.orders.length && <p className="billing-empty">暂无订单</p>}</div>
        {order && <div className="billing-editor"><h3>核验订单 {order.id.slice(0, 8)} · {order.customerName}</h3><form className="billing-form" onSubmit={submit(async () => { await billingRequest(`platform-billing/orders/${order.id}/review`, { decision, note: reviewNote.trim(), ...(decision === 'approved' ? { reference: reference.trim(), amountFen: yuanToFen(received) } : {}) }); setOrder(null); }, '订单核验结果已保存')}>
          <Field label="核验结果"><select value={decision} onChange={e => setDecision(e.target.value)}><option value="approved">确认到账并开通</option><option value="rejected">驳回订单</option></select></Field>
          {decision === 'approved' && <><Field label="实际到账金额 / 元"><input required inputMode="decimal" value={received} onChange={e => setReceived(e.target.value)} /></Field><Field label="收款凭证号"><input required maxLength={128} value={reference} onChange={e => setReference(e.target.value)} /></Field></>}
          <Field label="核验说明"><input required maxLength={500} value={reviewNote} onChange={e => setReviewNote(e.target.value)} /></Field><button className="btn primary" disabled={busy}><Save size={16} />保存核验</button>
        </form></div>}
      </>}
      {tab === 'catalog' && <>
        <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>商品</th><th>售价</th><th>使用时长</th><th>状态</th><th>在售</th></tr></thead><tbody>{data.products.map(row => { const current = row.credits === 0 && row.planCode === 'all_features'; return <tr key={row.id}><td>{row.name}<small>{current ? '全部功能' : '历史商品'}</small></td><td>{money(row.priceFen)}</td><td>{current ? `${row.durationDays} 天` : '-'}</td><td>{row.enabled ? '在售' : '已下架'}</td><td><input type="checkbox" aria-label={`销售 ${row.name}`} checked={row.enabled ?? false} disabled={busy || !current} onChange={e => void run(() => billingRequest(`platform-billing/products/${row.id}`, { enabled: e.target.checked }, 'PATCH'), '商品状态已保存')} /></td></tr>; })}</tbody></table></div>
        <div className="billing-editor"><h3>创建时长套餐 · 全部功能</h3><form className="billing-form" onSubmit={submit(async () => { await billingRequest('platform-billing/products', { name: product.name.trim(), priceFen: yuanToFen(product.price), credits: 0, planCode: 'all_features', durationDays: Number(product.durationDays), enabled: true }); setProduct({ name: '', price: '', durationDays: '30' }); }, '时长套餐已发布')}>
          <Field label="套餐名称"><input required maxLength={120} value={product.name} onChange={e => setProduct({ ...product, name: e.target.value })} /></Field>
          <Field label="售价 / 元"><input required inputMode="decimal" value={product.price} onChange={e => setProduct({ ...product, price: e.target.value })} /></Field>
          <Field label="有效天数"><input type="number" min="1" max="366" required value={product.durationDays} onChange={e => setProduct({ ...product, durationDays: e.target.value })} /></Field>
          <button className="btn primary" disabled={busy}><Plus size={16} />发布套餐</button>
        </form></div>
      </>}
      {tab === 'pending' && <>
        <p className="billing-note">仅处理切换前遗留的预占记录，新订阅任务不扣点。</p>
        <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>企业</th><th>历史任务</th><th>状态</th><th>异常</th><th>预占点数</th><th>操作</th></tr></thead><tbody>{data.pending.map(row => <tr key={row.id}><td>{row.customerName}</td><td title={row.taskId}>{row.taskId.slice(0, 8)}</td><td>{row.taskStatus}</td><td>{row.errorCode ?? '-'}</td><td>{row.maxCredits}</td><td><button className="btn outline" disabled={busy} onClick={() => { setReconcileId(row.id); setCharge('0'); setReconcileNote(''); }}>核对</button></td></tr>)}</tbody></table>{!data.pending.length && <p className="billing-empty">暂无历史待核对任务</p>}</div>
        {selectedPending && <div className="billing-editor"><h3>核对历史任务 {selectedPending.taskId.slice(0, 8)}</h3><form className="billing-form" onSubmit={submit(async () => { await billingRequest(`platform-billing/reservations/${reconcileId}/reconcile`, { chargeCredits: Number(charge), note: reconcileNote.trim() }); setReconcileId(''); }, '历史记录已核对')}><Field label={`历史结算点数（上限 ${selectedPending.maxCredits}）`}><input type="number" required min="0" max={selectedPending.maxCredits} value={charge} onChange={e => setCharge(e.target.value)} /></Field><Field label="核对依据"><input required maxLength={500} value={reconcileNote} onChange={e => setReconcileNote(e.target.value)} /></Field><button className="btn primary" disabled={busy}><Save size={16} />确认核对</button></form></div>}
      </>}
    </section>
  </div>;
}
