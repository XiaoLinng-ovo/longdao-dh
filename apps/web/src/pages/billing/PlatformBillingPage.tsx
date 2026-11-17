import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuthSession } from '../../features/auth/auth-session';
import { billingApi, billingRequest, billingStatus, dateTime, money, type BillingCustomer, type BillingOrder } from '../../services/billing-api';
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
  const { data, error, isPending, isFetching, refetch } = useQuery({ queryKey: ['platform-billing', session?.id, session?.workspaceId], queryFn: billingApi.platform, enabled: mode === 'server', retry: false });
  const [searchParams] = useSearchParams();
  const selectedFromLink = useRef('');
  const [tab, setTab] = useState('customers');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [customer, setCustomer] = useState<BillingCustomer | null>(null);
  const [ownerEmail, setOwnerEmail] = useState('');
  const [plan, setPlan] = useState('trial');
  const [until, setUntil] = useState(localDate());
  const [accountStatus, setAccountStatus] = useState('active');
  const [gift, setGift] = useState('100');
  const [reason, setReason] = useState('');
  const grantAttempt = useRef<{ signature: string; key: string } | null>(null);
  const [order, setOrder] = useState<BillingOrder | null>(null);
  const [decision, setDecision] = useState('approved');
  const [reference, setReference] = useState('');
  const [received, setReceived] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [product, setProduct] = useState({ name: '', price: '', credits: '1000', planCode: '', durationDays: '30' });
  const [rate, setRate] = useState('');
  const [rateCredits, setRateCredits] = useState('');
  const [reconcileId, setReconcileId] = useState('');
  const [charge, setCharge] = useState('0');
  const [reconcileNote, setReconcileNote] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitation, setInvitation] = useState<{ code: string; expiresAt: string; email: string } | null>(null);

  async function run(action: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(true); setNotice(''); setFailed(false);
    try { await action(); setNotice(success); await refetch(); }
    catch (cause) { setFailed(true); setNotice(cause instanceof Error ? cause.message : '操作失败'); }
    finally { setBusy(false); }
  }
  const submit = (action: () => Promise<unknown>, success: string) => (event: FormEvent) => { event.preventDefault(); void run(action, success); };
  function editCustomer(row: BillingCustomer) {
    setCustomer(row); setOwnerEmail(row.ownerEmail ?? ''); setPlan(row.planCode ?? 'trial');
    setUntil(localDate(row.subscriptionUntil)); setAccountStatus(row.status ?? 'active'); setReason(''); setNotice('');
  }
  const linkedWorkspace=searchParams.get('workspaceId')??'';
  useEffect(()=>{
    if(!linkedWorkspace||selectedFromLink.current===linkedWorkspace)return;
    const row=data?.customers.find(value=>value.workspaceId===linkedWorkspace);
    if(!row)return;
    selectedFromLink.current=linkedWorkspace;
    setCustomer(row);setOwnerEmail(row.ownerEmail??'');setPlan(row.planCode??'trial');
    setUntil(localDate(row.subscriptionUntil));setAccountStatus(row.status??'active');setReason('');setNotice('');setTab('customers');
  },[data?.customers,linkedWorkspace]);
  if (mode !== 'server') return <p>商业化管理需要连接正式服务。</p>;
  if (isPending) return <OperationProgress title="正在加载商业化管理…" />;
  if (error || !data) return <section className="billing-page"><h2>商业化管理</h2><p role="alert">{error?.message ?? '加载失败'}</p><Link to="/billing">返回费用中心</Link></section>;
  const selectedPending = data.pending.find(row => row.id === reconcileId);
  return <div className="billing-page">
      <OperationProgress active={busy} title="正在保存商业化设置" />
    <OperationProgress active={isFetching&&!isPending&&!busy} title="正在刷新管理数据" />
    <header className="billing-heading"><div><h2><ShieldCheck size={22} />商业化管理</h2><p>客户开通 · 人工到账核验 · 算力对账</p></div><div className="billing-actions"><Link to="/billing" className="btn outline"><ArrowLeft size={16} />费用中心</Link><button className="billing-icon" aria-label="刷新管理数据" title="刷新管理数据" disabled={isFetching || busy} onClick={() => void refetch()}><RefreshCw size={18} /></button></div></header>
    {notice && <p className={failed ? 'billing-error' : 'billing-notice'} role={failed ? 'alert' : 'status'}>{notice}</p>}
    <div className="billing-tabs" role="tablist" aria-label="管理视图">{[['customers', '客户账户'], ['orders', '到账核验'], ['catalog', '套餐与计价'], ['pending', `待核对 ${data.pending.length}`], ['invitations', '邀请开户']].map(([key, label]) => <button id={`platform-tab-${key}`} key={key} role="tab" aria-selected={tab === key} aria-controls="platform-billing-panel" onClick={() => setTab(key)}>{label}</button>)}</div>
    <section id="platform-billing-panel" role="tabpanel" aria-labelledby={`platform-tab-${tab}`}>
      {tab === 'customers' && <>
        <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>客户 / 工作区</th><th>所有者</th><th>套餐</th><th>状态</th><th>到期</th><th>可用算力</th><th>操作</th></tr></thead><tbody>{data.customers.map(row => <tr key={row.workspaceId}><td>{row.organizationName}<small>{row.name}</small></td><td>{row.ownerEmail ?? '-'}</td><td>{data.plans.find(p => p.code === row.planCode)?.name ?? '未开通'}</td><td>{row.status ? billingStatus[row.status] : '-'}</td><td>{dateTime(row.subscriptionUntil)}</td><td>{row.available}</td><td><button className="btn outline" disabled={busy} onClick={() => editCustomer(row)}>配置</button></td></tr>)}</tbody></table>{!data.customers.length && <p className="billing-empty">暂无客户</p>}</div>
        {customer && <div className="billing-editor" key={customer.workspaceId}><h3>{customer.name}</h3>
          <form className="billing-form" onSubmit={submit(async () => { await billingRequest('platform-billing/customers', { workspaceId: customer.workspaceId, ownerEmail: ownerEmail.trim(), planCode: plan, subscriptionUntil: new Date(until).toISOString(), status: accountStatus }); }, '客户配置已保存')}>
            <Field label="所有者邮箱"><input type="email" required value={ownerEmail} onChange={e => setOwnerEmail(e.target.value)} /></Field>
            <Field label="套餐"><select value={plan} onChange={e => setPlan(e.target.value)}>{data.plans.map(p => <option key={p.code} value={p.code}>{p.name} · 并发 {p.concurrencyLimit}</option>)}</select></Field>
            <Field label="到期时间"><input type="datetime-local" required value={until} onChange={e => setUntil(e.target.value)} /></Field>
            <Field label="账户状态"><select value={accountStatus} onChange={e => setAccountStatus(e.target.value)}><option value="active">正常</option><option value="suspended">停用</option></select></Field>
            <button className="btn primary" disabled={busy}>保存客户配置</button>
          </form>
          <h3>分配算力</h3><form className="billing-form" onSubmit={submit(async () => {
            const body = { workspaceId: customer.workspaceId, credits: Number(gift), reason: reason.trim() };
            const signature = JSON.stringify(body);
            if (grantAttempt.current?.signature !== signature) grantAttempt.current = { signature, key: crypto.randomUUID() };
            await billingRequest('platform-billing/grants', { ...body, idempotencyKey: grantAttempt.current.key });
            grantAttempt.current = null; setReason('');
          }, '分配算力已入账')}><Field label="分配点数"><input type="number" min="1" max="100000000" required value={gift} onChange={e => setGift(e.target.value)} /></Field><Field label="分配原因"><input required maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></Field><button className="btn outline" disabled={busy || !data.customers.find(row => row.workspaceId === customer.workspaceId)?.planCode}>确认分配</button></form>
        </div>}
        <p className="billing-note">显示最近 200 个工作区。额度按客户组织共享；赠送不等同于收款。</p>
      </>}
      {tab === 'orders' && <>
        <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>订单</th><th>客户</th><th>商品</th><th>应收金额</th><th>状态</th><th>操作</th></tr></thead><tbody>{data.orders.map(row => <tr key={row.id}><td title={row.id}>{row.id.slice(0, 8)}</td><td>{row.customerName}</td><td>{row.snapshot.name}</td><td>{money(row.snapshot.priceFen)}</td><td>{row.status === 'pending' ? '待人工核验' : billingStatus[row.status]}</td><td>{row.status === 'pending' && <button className="btn outline" disabled={busy} onClick={() => { setOrder(row); setReceived((row.snapshot.priceFen / 100).toFixed(2)); setReference(''); setReviewNote(''); setDecision('approved'); }}>核验</button>}</td></tr>)}</tbody></table>{!data.orders.length && <p className="billing-empty">暂无订单</p>}</div>
        {order && <div className="billing-editor"><h3>核验订单 {order.id.slice(0, 8)} · {order.customerName}</h3><form className="billing-form" onSubmit={submit(async () => { await billingRequest(`platform-billing/orders/${order.id}/review`, { decision, note: reviewNote.trim(), ...(decision === 'approved' ? { reference: reference.trim(), amountFen: yuanToFen(received) } : {}) }); setOrder(null); }, '订单核验结果已保存')}>
          <Field label="核验结果"><select value={decision} onChange={e => setDecision(e.target.value)}><option value="approved">确认到账并开通</option><option value="rejected">驳回订单</option></select></Field>
          {decision === 'approved' && <><Field label="实收金额（元）"><input inputMode="decimal" required value={received} onChange={e => setReceived(e.target.value)} /></Field><Field label="唯一收款流水号"><input required maxLength={128} value={reference} onChange={e => setReference(e.target.value)} /></Field></>}
          <Field label="核验备注"><input required maxLength={500} value={reviewNote} onChange={e => setReviewNote(e.target.value)} /></Field><button className="btn primary" disabled={busy}>提交核验</button>
        </form><p className="billing-note">仅核验真实到账。订单创建者不可自审，同一流水号只能入账一次。</p></div>}
        <p className="billing-note">显示最近 200 条订单，待核验优先。</p>
      </>}
      {tab === 'catalog' && <>
        <h3>在售商品</h3><div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>名称</th><th>售价</th><th>算力点数</th><th>套餐天数</th><th>上架</th></tr></thead><tbody>{data.products.map(row => <tr key={row.id}><td>{row.name}</td><td>{money(row.priceFen)}</td><td>{row.credits}</td><td>{row.durationDays || '-'}</td><td><input type="checkbox" aria-label={`上架${row.name}`} checked={row.enabled ?? false} disabled={busy} onChange={e => void run(() => billingRequest(`platform-billing/products/${row.id}`, { enabled: e.target.checked }, 'PATCH'), '商品上架状态已更新')} /></td></tr>)}</tbody></table>{!data.products.length && <p className="billing-empty">暂无商品</p>}</div>
        <div className="billing-editor"><h3>新增商品版本</h3><form className="billing-form" onSubmit={submit(async () => {
          await billingRequest('platform-billing/products', { name: product.name.trim(), priceFen: yuanToFen(product.price), credits: Number(product.credits), planCode: product.planCode || null, durationDays: product.planCode ? Number(product.durationDays) : 0, enabled: false });
          setProduct({ name: '', price: '', credits: '1000', planCode: '', durationDays: '30' });
        }, '商品已创建为下架状态，请核对成本与售价后上架')}>
          <Field label="商品名称"><input required maxLength={120} value={product.name} onChange={e => setProduct({ ...product, name: e.target.value })} /></Field>
          <Field label="售价（元）"><input inputMode="decimal" required value={product.price} onChange={e => setProduct({ ...product, price: e.target.value })} /></Field>
          <Field label="算力点数"><input type="number" min="1" max="100000000" required value={product.credits} onChange={e => setProduct({ ...product, credits: e.target.value })} /></Field>
          <Field label="套餐类型"><select value={product.planCode} onChange={e => setProduct({ ...product, planCode: e.target.value })}><option value="">仅用量包</option>{data.plans.map(p => <option key={p.code} value={p.code}>{p.name}</option>)}</select></Field>
          {product.planCode && <Field label="有效天数"><input type="number" min="1" max="366" required value={product.durationDays} onChange={e => setProduct({ ...product, durationDays: e.target.value })} /></Field>}
          <button className="btn primary" disabled={busy}>创建商品</button>
        </form></div>
        <h3>任务计价</h3><div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>服务单位</th><th>算力点数</th><th>价格版本</th><th>操作</th></tr></thead><tbody>{data.rates.map(row => <tr key={row.service}><td>{row.name}</td><td>{row.credits}</td><td>v{row.version}</td><td><button className="btn outline" disabled={busy} onClick={() => { setRate(row.service); setRateCredits(String(row.credits)); }}>调整</button></td></tr>)}</tbody></table></div>
        {rate && <form className="billing-form billing-editor" onSubmit={submit(async () => { await billingRequest('platform-billing/rates', { service: rate, credits: Number(rateCredits) }, 'PUT'); setRate(''); }, '计价版本已更新，既有报价保持原价')}><Field label={data.rates.find(row => row.service === rate)?.name ?? rate}><input type="number" min="1" max="100000" required value={rateCredits} onChange={e => setRateCredits(e.target.value)} /></Field><button className="btn primary" disabled={busy}>确认调价</button></form>}
        <p className="billing-warning">初始算力费率仅供配置，尚未经真实成本验证。正式销售前请完成成本核算；历史订单和已确认报价保留原始快照。</p>
      </>}
      {tab === 'pending' && <>
        <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>客户</th><th>任务</th><th>任务状态</th><th>异常</th><th>预占点数</th><th>操作</th></tr></thead><tbody>{data.pending.map(row => <tr key={row.id}><td>{row.customerName}</td><td title={row.taskId}>{row.taskId.slice(0, 8)}</td><td>{row.taskStatus}</td><td>{row.errorCode ?? '缺少可核验产物'}</td><td>{row.maxCredits}</td><td><button className="btn outline" disabled={busy} onClick={() => { setReconcileId(row.id); setCharge('0'); setReconcileNote(''); }}>核对</button></td></tr>)}</tbody></table>{!data.pending.length && <p className="billing-empty">暂无待核对任务</p>}</div>
        {selectedPending && <div className="billing-editor"><h3>核对任务 {selectedPending.taskId.slice(0, 8)}</h3><form className="billing-form" onSubmit={submit(async () => { await billingRequest(`platform-billing/reservations/${reconcileId}/reconcile`, { chargeCredits: Number(charge), note: reconcileNote.trim() }); setReconcileId(''); }, '核对完成，额度与流水已同步更新')}><Field label={`实结算点数（上限 ${selectedPending.maxCredits}）`}><input type="number" required min="0" max={selectedPending.maxCredits} value={charge} onChange={e => setCharge(e.target.value)} /></Field><Field label="核对依据"><input required maxLength={500} value={reconcileNote} onChange={e => setReconcileNote(e.target.value)} /></Field><button className="btn primary" disabled={busy}>确认结算</button></form><p className="billing-note">核实供应商执行结果与交付记录后结算，填 0 将释放全部预占。结算后不可直接修改。</p></div>}
      </>}
      {tab === 'invitations' && <>
        <h3>邀请客户开户</h3><form className="billing-form" onSubmit={submit(async () => { const result = await billingRequest<{ code: string; expiresAt: string }>('platform-billing/invitations', { email: inviteEmail.trim() }); setInvitation({ ...result, email: inviteEmail.trim() }); }, '邀请码已生成')}><Field label="注册邮箱"><input type="email" required maxLength={254} value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} /></Field><button className="btn primary" disabled={busy}>生成邀请码</button></form>
        {invitation && <div className="billing-invitation" role="status"><h3>{invitation.email}</h3><p>邀请码仅在本次页面显示，请通过可信渠道交付给客户。</p><code>{invitation.code}</code><p>有效至 {dateTime(invitation.expiresAt)}，仅可由该邮箱使用一次。</p><button className="btn outline" onClick={() => setInvitation(null)}>隐藏邀请码</button></div>}
        <p className="billing-note">注册后账户初始无可用算力，须由平台分配算力或核验购买订单。生产环境仅接受邀请注册。</p>
      </>}
    </section>
  </div>;
}
