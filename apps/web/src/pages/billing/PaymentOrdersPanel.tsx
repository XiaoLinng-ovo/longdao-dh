import { useFailureReporter } from '../../app/useFailureFeedback';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ExternalLink, RefreshCw, RotateCcw, X } from 'lucide-react';
import { useAuthSession } from '../../features/auth/auth-session';
import { billingApi, billingRequest, billingStatus, dateTime, money, type PaymentOperations, type PaymentOrder } from '../../services/billing-api';

export function paymentLabel(order: PaymentOrder) {
  if (order.refundStatus === 'succeeded') return '已全额退款';
  if (order.refundStatus === 'pending') return '退款处理中 · 算力已冻结';
  if (order.paymentChannel !== 'alipay') return billingStatus[order.status] ?? order.status;
  if (order.paymentStatus === 'paid') return order.fulfillment === 'delivered' ? '已付款 · 已开通' : '已付款 · 开通处理中';
  if (order.paymentStatus === 'closed') return '支付已关闭';
  if (order.paymentError) return '支付结果待确认';
  return '待支付宝付款';
}

export function PaymentOrdersPanel({ admin = false, canPurchase = false, paymentEnabled = false }: {
  admin?: boolean; canPurchase?: boolean; paymentEnabled?: boolean;
}) {
  const { session } = useAuthSession();
  const reportFailure = useFailureReporter('费用操作', true);
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<string | null>(null);
  const [refundOrder, setRefundOrder] = useState<PaymentOrder | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState('');
  const yesterday = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - 86400000));
  const [billDate, setBillDate] = useState(yesterday);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ['payment-orders', admin, session?.id, session?.workspaceId, page],
    queryFn: () => admin ? billingApi.payments(page) : billingApi.orders(page), refetchInterval: 8000 });
  const operations = admin ? data as PaymentOperations | undefined : undefined;
  const selected = data?.items.find(row => row.id === detail);

  async function run(action: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(true); setNotice(''); setFailed(false);
    try {
      await action(); setNotice(success);
      await refetch(); await client.invalidateQueries({ queryKey: ['billing'] });
    } catch (cause) { setFailed(true); setNotice(reportFailure(cause)); }
    finally { setBusy(false); }
  }
  if (isPending) return <p role="status">正在加载购买订单…</p>;
  if (error || !data) return <div role="alert"><p>{error?.message ?? '订单加载失败'}</p><button className="btn outline" onClick={() => void refetch()}>重试</button></div>;
  return <>
    {operations && <p className={operations.options.enabled ? 'billing-notice' : 'billing-warning'}>支付宝：{operations.options.enabled ? operations.options.environment === 'sandbox' ? '沙箱测试' : '正式收款已开启' : '在线收款未开放'}</p>}
    {notice && <p className={failed ? 'billing-error' : 'billing-notice'} role={failed ? 'alert' : 'status'}>{notice}</p>}
    <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>订单 / 时间</th><th>商品</th><th>金额 / 内容</th><th>支付与开通</th><th>操作</th></tr></thead><tbody>
      {data.items.map(row => <tr key={row.id}><td><button className="billing-order-link" onClick={() => setDetail(row.id)}>{row.id}</button><small>{dateTime(row.createdAt)}</small></td><td>{row.snapshot.name}{row.environment === 'sandbox' && <small>沙箱订单</small>}</td><td>{money(row.snapshot.priceFen)}<small>{row.snapshot.planCode === 'all_features' ? `全部功能 · ${row.snapshot.durationDays} 天` : `历史商品 · ${row.snapshot.credits} 点`}</small></td><td>{paymentLabel(row)}{row.paymentError && <small>{row.paymentError}</small>}{row.refundError && <small>{row.refundError}</small>}</td><td><div className="billing-actions">
        {!admin && canPurchase && paymentEnabled && row.snapshot.planCode === 'all_features' && row.snapshot.credits === 0 && row.status === 'pending' && !['paid', 'closed'].includes(row.paymentStatus ?? '') && <button className="btn outline" disabled={busy} onClick={() => void run(async () => { const result = await billingApi.checkout(row.id); window.location.assign(result.url); }, '正在进入支付宝收银台')}><ExternalLink size={15} />继续支付</button>}
        {row.paymentId && <button className="billing-icon" title="查询支付与退款结果" aria-label={`查询订单 ${row.id}`} disabled={busy} onClick={() => void run(() => billingRequest(admin ? `platform-billing/payments/${row.paymentId}/refresh` : `billing/orders/${row.id}/refresh-payment`, {}), '已查询订单；未确认的支付和退款将继续核验')}><RefreshCw size={16} /></button>}
        {admin && row.paymentStatus === 'paid' && row.fulfillment === 'delivered' && !row.refundId && !row.snapshot.planCode && <button className="btn outline" disabled={busy} onClick={() => { setRefundOrder(row); setReason(''); setNotice(''); }}><RotateCcw size={15} />全额退款</button>}
      </div></td></tr>)}
    </tbody></table>{!data.items.length && <p className="billing-empty">暂无购买订单</p>}</div>
    <div className="billing-pagination"><span>共 {data.total} 笔 · 第 {page} / {Math.max(1, data.pageInfo.totalPages)} 页</span><button className="billing-icon" title="上一页" aria-label="上一页" disabled={!data.pageInfo.hasPreviousPage || busy} onClick={() => { setPage(p => p - 1); setDetail(null); }}><ChevronLeft size={17} /></button><button className="billing-icon" title="下一页" aria-label="下一页" disabled={!data.pageInfo.hasNextPage || busy} onClick={() => { setPage(p => p + 1); setDetail(null); }}><ChevronRight size={17} /></button></div>
    {selected && <section className="billing-editor"><div className="billing-heading"><h3>订单详情</h3><button className="billing-icon" title="关闭详情" aria-label="关闭详情" onClick={() => setDetail(null)}><X size={16} /></button></div><dl className="billing-payment-details">
      <dt>订单号</dt><dd>{selected.id}</dd><dt>到账组织</dt><dd>{selected.organizationId}</dd><dt>状态</dt><dd>{paymentLabel(selected)}</dd>
      <dt>购买内容</dt><dd>{selected.snapshot.name} · {selected.snapshot.planCode === 'all_features' ? `全部功能 · ${selected.snapshot.durationDays} 天` : `历史商品 · ${selected.snapshot.credits} 点`} · {money(selected.snapshot.priceFen)}</dd><dt>商户订单号</dt><dd>{selected.merchantOrderNo ?? '-'}</dd><dt>支付宝交易号</dt><dd>{selected.tradeNo ?? '-'}</dd>
      <dt>付款时间</dt><dd>{dateTime(selected.paidAt)}</dd><dt>支付截止</dt><dd>{dateTime(selected.expiresAt)}</dd><dt>退款金额</dt><dd>{selected.refundAmountFen ? money(selected.refundAmountFen) : '-'}</dd><dt>备注</dt><dd>{selected.refundReason ?? selected.reviewNote ?? '-'}</dd>
    </dl></section>}
    {refundOrder && <section className="billing-editor"><h3>全额退款确认</h3><p>订单 {refundOrder.id}</p><p>退回 {money(refundOrder.snapshot.priceFen)}，收回 {refundOrder.snapshot.credits} 点。仅限整包未使用、未预占的算力。</p><form className="billing-form" onSubmit={event => { event.preventDefault(); void run(async () => { await billingRequest(`platform-billing/payments/${refundOrder.paymentId}/refund`, { reason: reason.trim() }); setRefundOrder(null); }, '退款已受理，请以订单中的退款状态为准'); }}><label className="billing-field"><span>审批依据</span><input required maxLength={200} value={reason} onChange={event => setReason(event.target.value)} /></label><button className="btn primary" disabled={busy || !reason.trim()}>确认退款并冻结算力</button><button type="button" className="btn outline" disabled={busy} onClick={() => setRefundOrder(null)}>取消</button></form></section>}
    {operations && <>
      <h3>支付宝账单核对</h3><form className="billing-form" onSubmit={event => { event.preventDefault(); void run(() => billingRequest('platform-billing/reconciliations', { configVersion: version || operations.versions[0]?.version, billDate }), '账单核对完成'); }}><label className="billing-field"><span>商户配置版本</span><select required value={version || operations.versions[0]?.version || ''} onChange={event => setVersion(event.target.value)}>{!operations.versions.length && <option value="">未配置</option>}{operations.versions.map(item => <option key={item.version} value={item.version}>{item.version} · {item.environment === 'sandbox' ? '沙箱' : '正式'}</option>)}</select></label><label className="billing-field"><span>账单日期</span><input type="date" required max={yesterday} value={billDate} onChange={event => setBillDate(event.target.value)} /></label><button className="btn outline" disabled={busy || !operations.versions.length}>核对账单</button></form>
      <div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>日期 / 配置</th><th>状态</th><th>收款 / 退款 / 手续费</th><th>差异</th></tr></thead><tbody>{operations.reconciliations.map(row => <tr key={row.id}><td>{row.billDate}<small>{row.configVersion}</small></td><td>{{ completed: '已完成', running: '核对中', error: '核对失败' }[row.status] ?? row.status}<small>{row.lastError}</small></td><td>{money(row.summary.paymentFen ?? 0)} / {money(row.summary.refundFen ?? 0)} / {money(row.summary.feeFen ?? 0)}</td><td>{row.differences.length ? <details><summary>{row.differences.length} 项待核对</summary>{row.differences.map((diff, i) => <pre className="billing-difference" key={i}>{JSON.stringify(diff, null, 2)}</pre>)}</details> : '-'}</td></tr>)}</tbody></table></div>
      <h3>支付异常日志</h3><div className="billing-table-wrap"><table className="billing-table"><thead><tr><th>时间</th><th>环节</th><th>支付记录</th><th>错误编号</th></tr></thead><tbody>{operations.errors.map(row => <tr key={row.id}><td>{dateTime(row.createdAt)}</td><td>{row.stage}</td><td>{row.paymentId ?? '-'}</td><td>{row.errorCode}</td></tr>)}</tbody></table>{!operations.errors.length && <p className="billing-empty">暂无支付异常</p>}</div>
    </>}
  </>;
}
