import { useEffect, useMemo, useState } from 'react';
import { logOperation } from '../../services/operation-log';
import { PageHeader } from '../../components/PageHeader';
import { apiClient, apiMode } from '../../services/api-client';
import type { AnalyticsReport, AnalyticsQuery } from '../../features/workspace/types';

type AnalyticsGetter = (query: AnalyticsQuery) => Promise<AnalyticsReport>;

type AnalyticsPageProps = {
  state: { selectedProductIds: string[] };
  notify: (message: string) => void;
  Card: React.ComponentType<any>;
  Status: React.ComponentType<any>;
  TrendChart: React.ComponentType<any>;
  Funnel: React.ComponentType<any>;
  getAnalytics?: AnalyticsGetter;
};

function formatMoney(value: number): string {
  if (value >= 100000000) return `${(value / 100000000).toFixed(2)}亿`;
  if (value >= 10000) return `${(value / 10000).toFixed(0)}万`;
  return `¥${Math.round(value).toLocaleString('zh-CN')}`;
}

function formatCount(value: number): string {
  return Math.round(value).toLocaleString('zh-CN');
}

function formatRoi(value: number): string {
  return value === 0 ? '0' : value.toFixed(2);
}

export function AnalyticsPage({ state, notify, Card, Status, TrendChart, Funnel, getAnalytics = apiClient.analytics.get }: AnalyticsPageProps) {
  const [period, setPeriod] = useState('近7天');
  const [product, setProduct] = useState('全部已选商品');
  const [applied, setApplied] = useState<string[]>([]);
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const query = useMemo<AnalyticsQuery>(() => ({
    period: period === '近30天' ? '30d' : '7d',
    productId: product === '全部已选商品' ? '' : product,
  }), [period, product]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    getAnalytics(query)
      .then((next) => { if (active) setReport(next); })
      .catch(() => { if (active) setError('分析数据暂时无法加载，请稍后重试。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, getAnalytics]);

  const summary = report?.summary;
  const metrics = [
    ['成交 GMV', summary ? formatMoney(summary.gmv) : '--', '实时累计'],
    ['订单数', summary ? formatCount(summary.orders) : '--', '实时累计'],
    ['整体 ROI', summary ? formatRoi(summary.roi) : '--', 'GMV ÷ 消耗'],
    ['投放消耗', summary ? formatMoney(summary.spend) : '--', '实时累计'],
    ['退款率', summary ? `${summary.refundRate.toFixed(1)}%` : '--', '周期退款 ÷ 成交'],
  ] as const;

  const trendSeries = report?.roiTrend?.find((series) => series.points.length > 1);
  const funnelStages = (report?.contentFunnel?.length ? report.contentFunnel : report?.trafficFunnel) ?? [];
  const suggestions = report?.suggestions ?? [];
  const channels = report?.channelContribution ?? [];
  const applySuggestion = (id: string) => { setApplied((current) => current.includes(id) ? current : [...current, id]); };

  return <>
    <PageHeader
      eyebrow="05 · 营销分析"
      title="用数据复盘每一次增长"
      description="从内容链路到投放转化，定位下一步最值得投入的动作"
      actions={<button className="btn outline" onClick={() => { logOperation('analytics.export'); notify('报告已导出'); }} data-testid="analytics.export">⇩ 导出报告</button>}
    />
    <Card className="filter-card">
      <div className="filter-row">
        <label>时间范围
          <select value={period} onChange={(event) => { setPeriod(event.target.value); logOperation('analytics.period.switch', event.target.value); }} data-testid="analytics.switch">
            <option>近7天</option><option>近30天</option>
          </select>
        </label>
        <label>商品
          <select value={product} onChange={(event) => { setProduct(event.target.value); logOperation('analytics.product.switch', event.target.value); }}>
            <option>全部已选商品</option>
            {state.selectedProductIds.map((id) => <option key={id}>{id}</option>)}
          </select>
        </label>
        <Status tone="cyan">{apiMode === 'server' ? '服务数据已连接' : '实时模拟数据'}</Status>
      </div>
    </Card>

    {loading && <div className="empty" role="status">正在加载分析数据...</div>}
    {error && !loading && <div className="empty error" role="alert">{error}</div>}

    <div className="stat-grid">{metrics.map(([label, value, trend]) => (
      <div className="stat-card" key={label}><span className="stat-label">{label}</span><strong>{value}</strong><small>{trend}</small></div>
    ))}</div>

    <div className="dashboard-grid">
      <Card title="内容链路漏斗" subtitle="选品池 → 视频匹配 → 裂变生成 → 曝光 → 成交">
        {funnelStages.length ? <Funnel stages={funnelStages} /> : <div className="empty" role="status">暂无漏斗数据</div>}
      </Card>
      <Card title="ROI 趋势" subtitle={`${product} · ${period}`}>
        {trendSeries ? <TrendChart series={trendSeries} /> : <div className="trend-empty" role="status">当前周期暂无足够正向 ROI 趋势数据</div>}
      </Card>
    </div>

    <Card title="渠道贡献" subtitle="按播放量占比排序">
      {channels.length ? (
        <div className="channel-grid">
          {channels.map((item) => (
            <div className="channel-item" key={item.label}>
              <div className="channel-head"><span className="channel-dot" style={{ background: item.color }} /><span>{item.label}</span></div>
              <div className="channel-bar"><span style={{ width: `${item.value}%`, background: item.color }} /></div>
              <div className="channel-foot"><span>播放占比</span><span>{item.value}%</span></div>
            </div>
          ))}
        </div>
      ) : (
        <div className="channel-empty" role="status">暂无渠道贡献数据</div>
      )}
    </Card>

    <Card title="智能增长建议" subtitle="基于当前数据自动生成">
      {suggestions.length ? (
        <div className="suggestion-list">
          {suggestions.map((suggestion, index) => {
            const isApplied = applied.includes(suggestion.id);
            const severityTone = suggestion.severity === 'critical' ? 'red' : suggestion.severity === 'warning' ? 'orange' : 'blue';
            return (
              <div className="suggestion" key={suggestion.id}>
                <div>
                  <Status tone={isApplied ? 'green' : severityTone}>{isApplied ? '已应用' : suggestion.severity === 'critical' ? '高优先级' : suggestion.severity === 'warning' ? '建议' : '观察'}</Status>
                  <h4>{suggestion.title}</h4>
                  <p>{suggestion.description}</p>
                </div>
                <button
                  className="btn outline"
                  onClick={() => { applySuggestion(suggestion.id); logOperation('analytics.suggestion.apply', suggestion.id); notify('建议已应用到投流策略'); }}
                  data-testid={index === 0 ? 'analytics.suggestion' : `analytics.suggestion.${suggestion.id}`}
                  disabled={isApplied}
                >
                  {isApplied ? '已应用' : '应用'}
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="empty" role="status">暂无可执行的增长建议</div>
      )}
    </Card>
  </>;
}
