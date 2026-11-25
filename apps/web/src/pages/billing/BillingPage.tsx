import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarClock, RefreshCw, ShoppingCart } from 'lucide-react';
import { useFailureReporter } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useAuthSession } from '../../features/auth/auth-session';
import { billingApi, dateTime, money, type BillingProduct } from '../../services/billing-api';
import { PaymentOrdersPanel } from './PaymentOrdersPanel';
import '../../features/billing/billing.css';

const taskNames: Record<string, string> = { 'frame-analysis': '视频分析', storyboard: '文案分镜', 'product-video': '视频生成', 'batch-fission': '批量裂变' };
const taskStatuses: Record<string, string> = { queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };

export function BillingPage() {
  const { mode, session } = useAuthSession();
  const reportFailure = useFailureReporter('订阅操作', true);
  const client = useQueryClient();
  const { data, error, isPending, refetch, isFetching } = useQuery({ queryKey: ['billing', session?.id, session?.workspaceId], queryFn: billingApi.summary, enabled: mode === 'server', refetchInterval: 15000 });
  const [tab, setTab] = useState('usage');
  const [searchParams, setSearchParams] = useSearchParams();
  const returnedFromPayment = searchParams.get('payment_return') === '1';
  const [selected, setSelected] = useState<BillingProduct | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const orderKeys = useRef(new Map<string, string>());
  const purchasePanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!returnedFromPayment) return;
    setTab('orders'); setMessage('正在核验付款及订阅开通状态，请以订单结果为准。');
    const next = new URLSearchParams(searchParams); next.delete('payment_return');
    setSearchParams(next, { replace: true });
  }, [returnedFromPayment, searchParams, setSearchParams]);
  useEffect(() => {
    if (selected) { purchasePanel.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }); purchasePanel.current?.focus(); }
  }, [selected]);
  async function purchase() {
    if (!selected || busy) return;
    setBusy(true); setMessage('');
    const storageKey = `billing-order:v1:${session?.id}:${session?.workspaceId}:${selected.id}`;
    let saved: string | null = null;
    try { saved = localStorage.getItem(storageKey); } catch { /* Orders also persist on the server. */ }
    const key = saved ?? orderKeys.current.get(selected.id) ?? crypto.randomUUID();
    orderKeys.current.set(selected.id, key);
    try { localStorage.setItem(storageKey, key); } catch { /* Keep the in-memory attempt key. */ }
    try {
      const result = await billingApi.order(selected.id, key);
      setMessage(`订单 ${result.id} 已保存，尚未确认付款。`);
      try { localStorage.removeItem(storageKey); } catch { /* Replay returns the same server order. */ }
      orderKeys.current.delete(selected.id); setSelected(null); setTab('orders');
      await Promise.all([client.invalidateQueries({ queryKey: ['billing'] }), client.invalidateQueries({ queryKey: ['payment-orders'] })]);
      if (data?.paymentOptions?.enabled) {
        const checkout = await billingApi.checkout(result.id);
        window.location.assign(checkout.url);
      } else setMessage(`订单 ${result.id} 已保存，等待平台人工核验收款，订阅尚未开通。`);
    } catch (cause) { setMessage(reportFailure(cause)); }
    finally { setBusy(false); }
  }
  if (mode !== 'server') return <section className="billing-page"><h2>订阅中心</h2><p>请连接正式服务后查看企业订阅。</p></section>;
  if (isPending) return <OperationProgress title="正在加载企业订阅…" />;
  if (error || !data) return <section><p role="alert">{error?.message ?? '订阅加载失败'}</p><button className="btn outline" onClick={() => void refetch()}>重试</button></section>;
  const personal = data.scope === 'personal';
  const subscription = data.subscription;
  const days = subscription ? Math.max(0, Math.ceil((new Date(subscription.subscriptionUntil).getTime() - Date.now()) / 86400000)) : 0;
  const status = data.freeGeneration ? '平台管理账号' : !subscription ? '未开通' : subscription.status !== 'active' ? '已停用' : subscription.active ? '使用中' : '已到期';
  const tabs = personal ? [['usage', '我的任务']] : [['usage', '企业任务'], ['orders', '订阅订单'], ['products', '续费订阅'], ...(data.ledger.length ? [['ledger', '历史账本']] : [])];
  return <div className="billing-page">
    <OperationProgress active={busy} title="正在提交订阅订单" />
    <header className="billing-heading"><h2><CalendarClock size={22} />订阅中心</h2><div className="billing-actions">
      {data.isPlatformOperator && <Link className="btn outline" to="/platform-billing">订阅管理</Link>}
      <button className="billing-icon" aria-label="刷新企业订阅" title="刷新" disabled={isFetching} onClick={() => void refetch()}><RefreshCw size={18} /></button>
    </div></header>
    <div className="billing-balances billing-subscription">
      <div><span>全部功能订阅</span><strong>{status}</strong><small>企业内共享</small></div>
      <div><span>到期时间</span><strong className="billing-expiry">{dateTime(subscription?.subscriptionUntil ?? null)}</strong></div>
      <div><span>剩余有效时长</span><strong>{days}<small> 天</small></strong></div>
    </div>
    <p className="billing-note">企业 API Key 的模型费用由企业与上游结算，平台不按任务扣费。内部语音包含在订阅中，受企业月度配额和并发限制。</p>
    {!data.freeGeneration && !subscription?.active && <p className="billing-warning" role="status">{personal ? '企业订阅未生效，请联系企业管理员续费。' : '订阅未生效，暂不能开始新业务任务；历史记录、企业配置和续费仍可访问。'}</p>}
    {message && <p role="status" className="billing-notice">{message}</p>}
    <div className="billing-tabs" role="tablist" aria-label="订阅视图">{tabs.map(([key, label]) => <button key={key} id={`billing-tab-${key}`} role="tab" aria-selected={tab === key} aria-controls="billing-panel" onClick={() => setTab(key)}>{label}</button>)}</div>
    <section id="billing-panel" role="tabpanel" aria-labelledby={`billing-tab-${tab}`}>
      {tab === 'usage' && <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>任务</th><th>类型</th><th>状态</th><th>提交时间</th></tr></thead><tbody>{(data.usage ?? []).map(row => <tr key={row.id}><td><Link to="/generation-tasks" title={row.taskId}>{row.taskId.slice(0, 8)}</Link></td><td>{taskNames[row.taskType] ?? row.taskType}</td><td>{taskStatuses[row.status] ?? row.status}</td><td>{dateTime(row.createdAt)}</td></tr>)}</tbody></table>{!data.usage?.length && <p className="billing-empty">暂无订阅任务记录</p>}</div>}
      {!personal && tab === 'orders' && <PaymentOrdersPanel canPurchase={data.canPurchase} paymentEnabled={data.paymentOptions?.enabled} />}
      {!personal && tab === 'products' && <><div className="billing-products">{data.products.map(product => <article className="billing-product" key={product.id}><h3>{product.name}</h3><strong>{money(product.priceFen)}</strong><p>全部功能 · {product.durationDays} 天</p><button className="btn primary" disabled={!data.canPurchase || busy} onClick={() => { setSelected(product); setMessage(''); }}><ShoppingCart size={16} />购买订阅</button></article>)}</div>{!data.products.length && <p className="billing-empty">暂无在售时长订阅，请联系平台。</p>}{!data.canPurchase && <p className="billing-note">由企业订阅负责人购买和续费。</p>}</>}
      {!personal && tab === 'ledger' && <><p className="billing-note">以下仅保留历史点数账本供核对，新任务不再产生点数扣费。</p><div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>时间</th><th>事项</th><th>可用变动</th><th>预占变动</th><th>历史消费</th></tr></thead><tbody>{data.ledger.map(row => <tr key={row.id}><td>{dateTime(row.createdAt)}</td><td>{row.note}</td><td>{row.availableDelta}</td><td>{row.reservedDelta}</td><td>{row.consumedDelta}</td></tr>)}</tbody></table></div></>}
    </section>
    {selected && !personal && <div ref={purchasePanel} tabIndex={-1} className="billing-purchase" role="region" aria-label="确认购买"><h3>确认购买：{selected.name}</h3><p>{money(selected.priceFen)} · 全部功能 · {selected.durationDays} 天</p><p>未到期从原到期时间续加，到期后从到账时开始计算。API 模型费用不包含在平台订阅费中。</p><p>{data.paymentOptions?.enabled ? `${data.paymentOptions.environment === 'sandbox' ? '支付宝沙箱测试，不作正式购买。' : '付款核验后自动开通。'}时长订阅退款需联系平台审核。` : '人工收款核验后开通，提交订单不代表付款成功。'}</p><div className="billing-actions"><button className="btn outline" disabled={busy} onClick={() => setSelected(null)}>取消</button><button className="btn primary" disabled={busy} onClick={() => void purchase()}>{busy ? '提交中…' : data.paymentOptions?.enabled ? '确认并前往支付宝' : '确认提交订单'}</button></div></div>}
  </div>;
}
