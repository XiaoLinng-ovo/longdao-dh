import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { RefreshCw, ShoppingCart, Wallet } from 'lucide-react';
import { useAuthSession } from '../../features/auth/auth-session';
import { billingApi, billingStatus, dateTime, money, type BillingProduct } from '../../services/billing-api';
import '../../features/billing/billing.css';

export function BillingPage() {
  const { mode, session } = useAuthSession();
  const client = useQueryClient();
  const { data, error, isPending, refetch, isFetching } = useQuery({ queryKey: ['billing', session?.id, session?.workspaceId], queryFn: billingApi.summary, enabled: mode === 'server', refetchInterval: 15000 });
  const [tab, setTab] = useState('usage');
  const [selected, setSelected] = useState<BillingProduct | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const orderKeys = useRef(new Map<string, string>());
  const purchasePanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) { purchasePanel.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }); purchasePanel.current?.focus(); }
  }, [selected]);
  async function purchase() {
    if (!selected || busy) return;
    setBusy(true); setMessage('');
    const key = orderKeys.current.get(selected.id) ?? crypto.randomUUID();
    orderKeys.current.set(selected.id, key);
    try {
      const result = await billingApi.order(selected.id, key);
      setMessage(`订单 ${result.id.slice(0, 8)} 已提交，等待平台提供收款信息并核验到账。尚未扣款或开通。`);
      orderKeys.current.delete(selected.id); setSelected(null);
      await client.invalidateQueries({ queryKey: ['billing'] });
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : '订单提交失败'); }
    finally { setBusy(false); }
  }
  if (mode !== 'server') return <section className="billing-page"><h2>费用中心</h2><p>请连接正式服务后查看账户与账单。</p></section>;
  if (isPending) return <OperationProgress title="正在加载费用账户…" />;
  if (error || !data) return <section><p role="alert">{error?.message ?? '账户加载失败'}</p><button className="btn outline" onClick={() => void refetch()}>重试</button></section>;
  const totals = data.balances.reduce((sum, row) => ({ available: sum.available + row.available, reserved: sum.reserved + row.reserved, consumed: sum.consumed + row.consumed }), { available: 0, reserved: 0, consumed: 0 });
  const expired = data.account && data.account.planCode !== 'trial' && new Date(data.account.subscriptionUntil).getTime() <= Date.now();
  return <div className="billing-page">
      <OperationProgress active={busy} title="正在处理费用账户操作" />
    <OperationProgress active={isFetching&&!isPending&&!busy} title="正在刷新账单" />
    <header className="billing-heading"><div><h2><Wallet size={22} />费用中心</h2><p>{data.freeGeneration ? '平台管理员' : data.account?.planName ?? '尚未开通算力账户'}{data.account && data.account.planCode !== 'trial' && !data.freeGeneration ? ` · 到期 ${dateTime(data.account.subscriptionUntil)}` : ''}</p></div>
      <div className="billing-actions">{data.isPlatformOperator && <Link className="btn outline" to="/platform-billing">商业化管理</Link>}<button className="billing-icon" title="刷新账单" aria-label="刷新账单" disabled={isFetching} onClick={() => void refetch()}><RefreshCw size={18} /></button></div></header>
    {(!data.freeGeneration && (!data.account || expired || data.account.status !== 'active')) && <p className="billing-warning" role="status">{!data.account ? '请联系平台开通客户账户。' : data.account.status !== 'active' ? '账户已停用，请联系平台。' : '套餐权益已到期，按量账户并发上限生效，已有算力仍可使用。'}</p>}
    {!data.freeGeneration && <p className="billing-notice" role="status">按算力使用，无免费生成额度</p>}
    <div className="billing-balances" aria-label="算力概况">{[{ label: '可用算力', value: totals.available }, { label: '任务预占', value: totals.reserved }, { label: '累计消费', value: totals.consumed }].map(item => <div key={item.label}><span>{item.label}</span><strong>{item.value.toLocaleString()}<small> 点</small></strong></div>)}</div>
    <div className="billing-source-row">{['paid', 'gift'].map(kind => { const balance = data.balances.find(row => row.kind === kind); return <span key={kind}>{kind === 'paid' ? '购买算力' : '管理员分配'}：{(balance?.available ?? 0).toLocaleString()} 点可用</span>; })}<span>任务并发上限：{data.account?.concurrencyLimit ?? '-'}</span></div>
    {message && <p role="status" className="billing-notice">{message}</p>}
    <div className="billing-tabs" role="tablist" aria-label="费用视图">{[['usage', '消费明细'], ['ledger', '算力流水'], ['orders', '购买订单'], ['products', '套餐与用量包']].map(([key, label]) => <button key={key} id={`billing-tab-${key}`} role="tab" aria-selected={tab === key} aria-controls="billing-panel" onClick={() => setTab(key)}>{label}</button>)}</div>
    <section id="billing-panel" role="tabpanel" aria-labelledby={`billing-tab-${tab}`}>
      {tab === 'usage' && <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>任务</th><th>服务</th><th>状态</th><th>预占上限</th><th>实际结算</th><th>时间</th></tr></thead><tbody>{data.reservations.map(row => <tr key={row.id}><td><Link to="/generation-tasks" title={row.taskId}>{row.taskId.slice(0, 8)}</Link></td><td>{{ 'frame-analysis': '视频分析', storyboard: '文案分镜', 'product-video': '视频生成', 'batch-fission': '批量裂变' }[row.taskType] ?? row.taskType}</td><td><span className={`billing-status ${row.status}`}>{billingStatus[row.status]}</span></td><td>{row.maxCredits}</td><td>{['reserved', 'pending'].includes(row.status) ? '-' : row.settledCredits}</td><td>{dateTime(row.createdAt)}</td></tr>)}</tbody></table>{!data.reservations.length && <div className="billing-empty"><strong>暂无消费记录</strong><span>开通套餐或购买用量包后，生成任务会在这里展示结算明细。</span><button type="button" className="btn outline small" onClick={() => setTab('products')}>查看套餐与用量包</button></div>}</div>}
      {tab === 'ledger' && <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>时间</th><th>事项</th><th>可用变动</th><th>预占变动</th><th>消费</th></tr></thead><tbody>{data.ledger.map(row => <tr key={row.id}><td>{dateTime(row.createdAt)}</td><td>{row.note}</td><td>{row.availableDelta > 0 ? '+' : ''}{row.availableDelta}</td><td>{row.reservedDelta > 0 ? '+' : ''}{row.reservedDelta}</td><td>{row.consumedDelta}</td></tr>)}</tbody></table>{!data.ledger.length && <p className="billing-empty">暂无算力流水</p>}</div>}
      {tab === 'orders' && <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>订单</th><th>商品</th><th>金额</th><th>算力</th><th>状态</th><th>审核备注</th></tr></thead><tbody>{data.orders.map(row => <tr key={row.id}><td title={row.id}>{row.id.slice(0, 8)}</td><td>{row.snapshot.name}</td><td>{money(row.snapshot.priceFen)}</td><td>{row.snapshot.credits}</td><td><span className={`billing-status ${row.status}`}>{row.status === 'pending' ? '待人工核验' : billingStatus[row.status]}</span></td><td>{row.reviewNote ?? '-'}</td></tr>)}</tbody></table>{!data.orders.length && <p className="billing-empty">暂无购买订单</p>}</div>}
      {tab === 'products' && <><div className="billing-products">{data.products.map(product => <article className="billing-product" key={product.id}><h3>{product.name}</h3><strong>{money(product.priceFen)}</strong><p>{product.credits.toLocaleString()} 点算力</p><p>{product.planCode ? `${product.durationDays} 天套餐` : '补充用量包'}</p><button className="btn primary" disabled={!data.canPurchase || busy} onClick={() => { setSelected(product); setMessage(''); }}><ShoppingCart size={16} />提交购买订单</button></article>)}</div>{!data.products.length && <p className="billing-empty">暂无在售套餐，请联系平台。</p>}{!data.canPurchase && <p className="billing-note">套餐与用量包由客户所有者购买。</p>}</>}
    </section>
    {tab !== 'products' && <p className="billing-note">显示最近 100 条记录；算力和账单按客户组织共享。</p>}
    {selected && <div ref={purchasePanel} tabIndex={-1} className="billing-purchase" role="region" aria-label="确认购买"><h3>确认购买：{selected.name}</h3><p>{money(selected.priceFen)} · {selected.credits} 点{selected.planCode ? ` · ${selected.durationDays} 天；跨套餐开通从审核时起算，原套餐剩余时长不折算` : ''}</p><p>人工收款核验后开通，请勿将提交订单视为付款成功。</p><div className="billing-actions"><button className="btn outline" disabled={busy} onClick={() => setSelected(null)}>取消</button><button className="btn primary" disabled={busy} onClick={() => void purchase()}>{busy ? '提交中…' : '确认提交订单'}</button></div></div>}
    {tab === 'products' && <><h3>当前算力单价</h3><div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>服务</th><th>算力点数</th><th>计价版本</th></tr></thead><tbody>{data.rates.map(rate => <tr key={rate.service}><td>{rate.name}</td><td>{rate.credits}</td><td>v{rate.version}</td></tr>)}</tbody></table></div></>}
  </div>;
}
