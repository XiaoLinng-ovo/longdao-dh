import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  useCampaignAttributionsQuery,
  useCampaignMetricsQuery,
  useCampaignOrdersQuery,
  useCampaignPerformanceQuery,
} from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import { dataQueryKeys } from '../../services/data/query-hooks';

const money = (value: number) => `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const roi = (value: number) => value.toFixed(2);

type DetailMode = 'orders' | 'attributions' | 'metrics';

export function CampaignPerformancePage() {
  const [campaignId, setCampaignId] = useState('');
  const [detailMode, setDetailMode] = useState<DetailMode>('orders');
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();

  const performanceQuery = useCampaignPerformanceQuery();
  const selectedId = campaignId || performanceQuery.data?.items[0]?.id || '';
  const ordersQuery = useCampaignOrdersQuery(selectedId, { enabled: detailMode === 'orders' && Boolean(selectedId) });
  const attributionsQuery = useCampaignAttributionsQuery(selectedId, { enabled: detailMode === 'attributions' && Boolean(selectedId) });
  const metricsQuery = useCampaignMetricsQuery(selectedId, { enabled: detailMode === 'metrics' && Boolean(selectedId) });

  const refundMutation = useMutation({
    mutationFn: ({ id, amount }: { id: string; amount: number }) => client.orders.refund(id, { status: 'refunded', refundAmount: amount }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: dataQueryKeys.campaignOrders(selectedId) });
      void queryClient.invalidateQueries({ queryKey: dataQueryKeys.campaignPerformance() });
    },
  });

  if (performanceQuery.isLoading) {
    return <div className="page-card"><div className="state-page" role="status">正在加载计划绩效...</div></div>;
  }

  if (performanceQuery.isError) {
    return <div className="page-card"><div className="state-page error" role="alert">计划绩效暂时无法加载，请稍后重试。</div></div>;
  }

  const report = performanceQuery.data;

  return (
    <div className="page-card">
      <div className="page-header">
        <div>
          <span className="eyebrow">08 · 计划绩效</span>
          <h2>投流计划效果与归因</h2>
          <p>按真实订单口径查看计划净 GMV、退款、ROI、订单与归因记录。</p>
        </div>
      </div>

      {report && (
        <div className="metric-grid">
          <div className="metric-card"><span>总消耗</span><strong>{money(report.summary.spend)}</strong></div>
          <div className="metric-card"><span>净 GMV</span><strong>{money(report.summary.netGmv)}</strong></div>
          <div className="metric-card"><span>订单数</span><strong>{report.summary.orders.toLocaleString('zh-CN')}</strong></div>
          <div className="metric-card"><span>退款金额</span><strong>{money(report.summary.refundAmount)}</strong></div>
          <div className="metric-card"><span>退款率</span><strong>{percent(report.summary.refundRate)}</strong></div>
          <div className="metric-card"><span>ROI</span><strong>{roi(report.summary.roi)}</strong></div>
        </div>
      )}

      {!report?.items.length && <div className="empty" role="status">暂无计划绩效数据。</div>}

      {!!report?.items.length && (
        <div className="table-panel">
          <table>
            <thead>
              <tr>
                <th>计划 ID</th>
                <th>名称</th>
                <th>状态</th>
                <th>消耗</th>
                <th>净 GMV</th>
                <th>订单数</th>
                <th>退款率</th>
                <th>ROI</th>
              </tr>
            </thead>
            <tbody>
              {report.items.map((item) => (
                <tr key={item.id} onClick={() => setCampaignId(item.id)} className={item.id === selectedId ? 'row-active' : undefined}>
                  <td>{item.id}</td>
                  <td>{item.name}</td>
                  <td>{item.status}</td>
                  <td>{money(item.spend)}</td>
                  <td>{money(item.netGmv)}</td>
                  <td>{item.orders.toLocaleString('zh-CN')}</td>
                  <td>{percent(item.refundRate)}</td>
                  <td>{roi(item.roi)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="filter-card campaign-performance-selector">
        <div className="selection-card-heading">
          <span>选择计划</span>
          <small>{report?.items.length ? `共 ${report.items.length} 个投流计划` : '暂无可查看计划'}</small>
        </div>
        {report?.items.length ? (
          <div className="selection-card-grid campaign-performance-plan-grid" role="group" aria-label="选择计划">
            {report.items.map((item) => {
              const selected = item.id === selectedId;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`selection-card${selected ? ' selected' : ''}`}
                  aria-pressed={selected}
                  data-testid={`campaign.performance.plan.${item.id}`}
                  onClick={() => setCampaignId(item.id)}
                >
                  <span className="selection-card-icon" aria-hidden="true">{selected ? '✓' : '○'}</span>
                  <span className="selection-card-content">
                    <strong>{item.name || item.id}</strong>
                    <small>{item.status} · ROI {roi(item.roi)}</small>
                    <em>净 GMV {money(item.netGmv)} · {item.orders.toLocaleString('zh-CN')} 单</em>
                  </span>
                </button>
              );
            })}
          </div>
        ) : <div className="selection-card-empty" role="status">暂无计划</div>}
        <select className="selection-card-compat" value={campaignId} onChange={(event) => setCampaignId(event.target.value)} aria-label="选择计划兼容选择器">
          <option value="">{report?.items.length ? '选择计划' : '暂无计划'}</option>
          {report?.items.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
        </select>
      </div>

      <div className="filter-card campaign-detail-mode-selector">
        <div className="selection-card-heading"><span>查看内容</span><small>点击卡片切换明细</small></div>
        <div className="selection-card-grid" role="group" aria-label="查看内容">
          {[
            { value: 'orders' as const, title: '订单明细', description: '查看订单金额与退款状态' },
            { value: 'attributions' as const, title: '归因明细', description: '查看视频与订单归因记录' },
            { value: 'metrics' as const, title: '同步指标', description: '查看平台回传的周期指标' },
          ].map((item) => {
            const selected = detailMode === item.value;
            return <button key={item.value} type="button" className={`selection-card${selected ? ' selected' : ''}`} aria-label={item.title} aria-pressed={selected} data-testid={`campaign.performance.mode.${item.value}`} onClick={() => setDetailMode(item.value)}>
              <span className="selection-card-icon" aria-hidden="true">{selected ? '✓' : '○'}</span>
              <span className="selection-card-content"><strong>{item.title}</strong><small>{item.description}</small></span>
            </button>;
          })}
        </div>
      </div>

      {!selectedId && <div className="empty" role="status">请选择计划查看订单或归因明细。</div>}

      {selectedId && detailMode === 'orders' && (
        <div className="table-panel">
          <h3>订单明细</h3>
          {ordersQuery.isLoading && <div className="state-page" role="status">正在加载订单明细...</div>}
          {ordersQuery.isError && <div className="state-page error" role="alert">订单明细暂时无法加载。</div>}
          {!ordersQuery.isLoading && !ordersQuery.isError && !ordersQuery.data?.length && <div className="empty" role="status">暂无订单明细。</div>}
          {!!ordersQuery.data?.length && (
            <table>
              <thead><tr><th>订单 ID</th><th>平台</th><th>金额</th><th>退款金额</th><th>状态</th><th>下单时间</th><th>操作</th></tr></thead>
              <tbody>
                {ordersQuery.data.map((order) => {
                  const refundable = ['paid', 'partial_refund'].includes(order.status);
                  const amount = Math.max(0, order.amount - order.refundAmount);
                  return (
                    <tr key={order.id}>
                      <td>{order.id}</td>
                      <td>{order.platform}</td>
                      <td>{money(order.amount)}</td>
                      <td>{money(order.refundAmount)}</td>
                      <td>{order.status}</td>
                      <td>{order.orderedAt ? new Date(order.orderedAt).toLocaleString('zh-CN') : '—'}</td>
                      <td><button type="button" disabled={!refundable || refundMutation.isPending} onClick={() => refundMutation.mutate({ id: order.id, amount })}>退款</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {refundMutation.isError && <div className="toast error" role="status">退款失败，请稍后重试</div>}
        </div>
      )}

      {selectedId && detailMode === 'attributions' && (
        <div className="table-panel">
          <h3>归因明细</h3>
          {attributionsQuery.isLoading && <div className="state-page" role="status">正在加载归因明细...</div>}
          {attributionsQuery.isError && <div className="state-page error" role="alert">归因明细暂时无法加载。</div>}
          {!attributionsQuery.isLoading && !attributionsQuery.isError && !attributionsQuery.data?.length && <div className="empty" role="status">暂无归因明细。</div>}
          {!!attributionsQuery.data?.length && (
            <table>
              <thead><tr><th>归因 ID</th><th>订单 ID</th><th>类型</th><th>视频素材</th><th>归因时间</th></tr></thead>
              <tbody>{attributionsQuery.data.map((record) => <tr key={record.id}><td>{record.id}</td><td>{record.orderId}</td><td>{record.attributionType}</td><td>{record.videoMaterialId ?? '—'}</td><td>{new Date(record.attributedAt).toLocaleString('zh-CN')}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}

      {selectedId && detailMode === 'metrics' && (
        <div className="table-panel">
          <h3>平台同步指标</h3>
          {metricsQuery.isLoading && <div className="state-page" role="status">正在加载同步指标...</div>}
          {metricsQuery.isError && <div className="state-page error" role="alert">同步指标暂时无法加载。</div>}
          {!metricsQuery.isLoading && !metricsQuery.isError && !metricsQuery.data?.items.length && <div className="empty" role="status">暂无同步指标。</div>}
          {!!metricsQuery.data?.items.length && (
            <table>
              <thead><tr><th>周期开始</th><th>周期结束</th><th>曝光</th><th>点击</th><th>订单</th><th>GMV</th><th>消耗</th><th>状态</th><th>同步时间</th></tr></thead>
              <tbody>{metricsQuery.data.items.map((item) => <tr key={item.id}><td>{item.periodStart}</td><td>{item.periodEnd}</td><td>{item.metrics.impressions?.toLocaleString('zh-CN') ?? '—'}</td><td>{item.metrics.clicks?.toLocaleString('zh-CN') ?? '—'}</td><td>{item.metrics.orders?.toLocaleString('zh-CN') ?? '—'}</td><td>{item.metrics.gmv ? money(item.metrics.gmv) : '—'}</td><td>{item.metrics.spend ? money(item.metrics.spend) : '—'}</td><td>{item.status}</td><td>{item.capturedAt ? new Date(item.capturedAt).toLocaleString('zh-CN') : '—'}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}