import { useEffect, useMemo, useState } from 'react';
import { logOperation } from '../../services/operation-log';
import { PageHeader } from '../../components/PageHeader';
import { apiClient, apiMode } from '../../services/api-client';
import type { AiCostReport, AnalyticsReport, AnalyticsQuery, AnalyticsView, AnalyticsViewCreateInput, MetricMeta, MetricAggregationResult } from '../../features/workspace/types';

type AnalyticsGetter = (query: AnalyticsQuery) => Promise<AnalyticsReport>;

type AnalyticsPageProps = {
  state: { selectedProductIds: string[] };
  notify: (message: string) => void;
  Card: React.ComponentType<any>;
  Status: React.ComponentType<any>;
  TrendChart: React.ComponentType<any>;
  Funnel: React.ComponentType<any>;
  getAnalytics?: AnalyticsGetter;
  getAiCost?: () => Promise<AiCostReport>;
  getViews?: () => Promise<AnalyticsView[]>;
  saveView?: (input: AnalyticsViewCreateInput) => Promise<AnalyticsView>;
  deleteView?: (id: string) => Promise<{ deleted: boolean; id: string }>;
  exportAnalytics?: (period: string) => Promise<string>;
  getViewResult?: (id: string) => Promise<MetricAggregationResult>;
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

function formatMetricValue(value: number, unit: string): string {
  if (unit === 'percent') return `${value.toFixed(2)}%`;
  if (unit === 'ratio') return Number(value.toFixed(4)).toString();
  if (unit === 'CNY') return `¥${value.toFixed(2)}`;
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function dimensionLabel(dimension: string): string {
  const labels: Record<string, string> = {
    campaign_id: '投流计划',
    product_id: '商品',
    platform: '平台',
    source_platform: '来源平台',
    status: '状态',
    task_type: '任务类型',
  };
  return labels[dimension] ?? dimension;
}

const FRESHNESS_LABEL: Record<MetricMeta['freshness'], { text: string; tone: string }> = {
  realtime: { text: '实时', tone: 'green' },
  delayed: { text: '延迟', tone: 'orange' },
  estimated: { text: '预估', tone: 'blue' },
};

function formatMetaTime(value: string | null): string {
  if (!value) return '暂无更新记录';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

type AnalyticsChoice = { value: string; label: string };

function AnalyticsChoiceCards({
  label,
  hint,
  value,
  options,
  selectTestId,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  options: readonly AnalyticsChoice[];
  selectTestId: string;
  onChange(value: string): void;
}) {
  return (
    <div className="analytics-choice-field" data-testid={`${selectTestId}.group`}>
      <div className="analytics-choice-heading"><span>{label}</span><small>{hint}</small></div>
      <div className="analytics-choice-grid" role="group" aria-label={label}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              className={`analytics-choice-card${selected ? ' selected' : ''}`}
              aria-pressed={selected}
              data-testid={`${selectTestId}.card.${option.value}`}
              onClick={() => onChange(option.value)}
            >
              <span aria-hidden="true">{selected ? '✓' : '○'}</span><strong>{option.label}</strong>
            </button>
          );
        })}
      </div>
      <select
        className="selection-card-compat"
        aria-label={`${label}兼容选择器`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-testid={selectTestId}
      >
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  );
}

function MetricMetaPanel({ metrics, period, generatedAt, Status }: { metrics: MetricMeta[]; period: string; generatedAt?: string; Status: React.ComponentType<any> }) {
  if (!metrics.length) return null;
  return (
    <div className="metric-meta-panel" data-testid="analytics.metric-meta">
      <div className="metric-meta-head">
        <strong>指标口径与数据新鲜度</strong>
        <span>周期 {period} · 生成于 {generatedAt ? formatMetaTime(generatedAt) : '—'}</span>
      </div>
      <div className="metric-meta-grid">
        {metrics.map((metric) => {
          const freshness = FRESHNESS_LABEL[metric.freshness];
          return (
            <div className="metric-meta-item" key={metric.key}>
              <div className="metric-meta-title"><span>{metric.name}</span><Status tone={freshness.tone}>{freshness.text}</Status></div>
              <small>{metric.formula}</small>
              <small>来源：{metric.source}</small>
              <small>更新时间：{formatMetaTime(metric.updatedAt)}</small>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AnalyticsPage({ state, notify, Card, Status, TrendChart, Funnel, getAnalytics = apiClient.analytics.get, getAiCost = apiClient.analytics.aiCost, getViews = apiClient.analytics.views.list, saveView = apiClient.analytics.views.save, deleteView = apiClient.analytics.views.remove, exportAnalytics = apiClient.analytics.export, getViewResult = apiClient.analytics.views.result }: AnalyticsPageProps) {
  const [period, setPeriod] = useState('近7天');
  const [product, setProduct] = useState('全部已选商品');
  const [applied, setApplied] = useState<string[]>([]);
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [aiCost, setAiCost] = useState<AiCostReport | null>(null);
  const [views, setViews] = useState<AnalyticsView[]>([]);
  const [viewName, setViewName] = useState('');
  const [savingView, setSavingView] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [viewResult, setViewResult] = useState<MetricAggregationResult | null>(null);
  const [viewResultId, setViewResultId] = useState('');
  const [loadingViewResult, setLoadingViewResult] = useState(false);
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

  useEffect(() => {
    let active = true;
    getAiCost()
      .then((next) => { if (active) setAiCost(next); })
      .catch(() => { if (active) setAiCost(null); });
    return () => { active = false; };
  }, [getAiCost]);

  useEffect(() => {
    let active = true;
    getViews()
      .then((next) => { if (active) setViews(next ?? []); })
      .catch(() => { if (active) setViews([]); });
    return () => { active = false; };
  }, [getViews]);

  const summary = report?.summary;
  const metrics = [
    ['成交 GMV', summary ? formatMoney(summary.gmv) : '--', '实时累计'],
    ['订单数', summary ? formatCount(summary.orders) : '--', '实时累计'],
    ['整体 ROI', summary ? formatRoi(summary.roi) : '--', 'GMV ÷ 消耗'],
    ['投放消耗', summary ? formatMoney(summary.spend) : '--', '实时累计'],
    ['退款率', summary ? `${summary.refundRate.toFixed(1)}%` : '--', '周期退款 ÷ 成交'],
    ['内容转化率', summary?.contentConversionRate != null ? `${summary.contentConversionRate.toFixed(1)}%` : '--', '成交订单 ÷ 视频点击'],
    ['预算使用率', summary?.budgetUsageRate != null ? `${summary.budgetUsageRate.toFixed(1)}%` : '--', '已消耗 ÷ 总预算'],
    ['素材产出效率', summary?.materialOutputEfficiency != null ? summary.materialOutputEfficiency.toFixed(2) : '--', '有效素材 ÷ 生成任务'],
  ] as const;

  const metaMetrics: MetricMeta[] = report?.meta ? [report.meta.metrics.overallRoi, report.meta.metrics.contentConversionRate, report.meta.metrics.budgetUsageRate, report.meta.metrics.materialOutputEfficiency].filter(Boolean) : [];

  const trendSeries = report?.roiTrend?.find((series) => series.points.length > 1);
  const funnelStages = (report?.contentFunnel?.length ? report.contentFunnel : report?.trafficFunnel) ?? [];
  const suggestions = report?.suggestions ?? [];
  const channels = report?.channelContribution ?? [];
  const applySuggestion = (id: string) => { setApplied((current) => current.includes(id) ? current : [...current, id]); };

  const handleSaveView = async () => {
    if (!viewName.trim() || savingView) return;
    setSavingView(true);
    try {
      const view = await saveView({ name: viewName.trim(), viewType: 'metric', config: { period, product } });
      setViews((current) => [view, ...current.filter((item) => item.id !== view.id)]);
      setViewName('');
      notify('分析视图已保存');
    } catch {
      notify('分析视图保存失败');
    } finally {
      setSavingView(false);
    }
  };

  const handleDeleteView = async (id: string) => {
    try {
      await deleteView(id);
      setViews((current) => current.filter((item) => item.id !== id));
      notify('分析视图已删除');
    } catch {
      notify('分析视图删除失败');
    }
  };

  const handleViewResult = async (id: string) => {
    if (loadingViewResult) return;
    setLoadingViewResult(true);
    setViewResultId(id);
    try {
      const next = await getViewResult(id);
      setViewResult(next);
      notify('已加载保存视图结果');
    } catch {
      setViewResult(null);
      notify('保存视图结果加载失败');
    } finally {
      setLoadingViewResult(false);
    }
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const csv = await exportAnalytics(query.period);
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof document !== 'undefined') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `analytics-${query.period}.csv`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
      }
      logOperation('analytics.export', query.period);
      notify('报告已导出');
    } catch {
      notify('报告导出失败');
    } finally {
      setExporting(false);
    }
  };

  return <>
    <PageHeader
      eyebrow="05 · 营销分析"
      title="用数据复盘每一次增长"
      description="从内容链路到投放转化，定位下一步最值得投入的动作"
      actions={<button className="btn outline" onClick={() => void handleExport()} disabled={exporting} data-testid="analytics.export">{exporting ? '导出中...' : '⇩ 导出报告'}</button>}
    />
    <Card className="filter-card">
      <div className="analytics-filter-grid">
        <AnalyticsChoiceCards
          label="时间范围"
          hint="选择统计周期"
          value={period}
          options={[{ value: '近7天', label: '近7天' }, { value: '近30天', label: '近30天' }]}
          selectTestId="analytics.switch"
          onChange={(value) => { setPeriod(value); logOperation('analytics.period.switch', value); }}
        />
        <AnalyticsChoiceCards
          label="商品"
          hint="选择分析范围"
          value={product}
          options={[{ value: '全部已选商品', label: '全部已选商品' }, ...state.selectedProductIds.map((id) => ({ value: id, label: id }))]}
          selectTestId="analytics.product"
          onChange={(value) => { setProduct(value); logOperation('analytics.product.switch', value); }}
        />
        <Status tone="cyan">{apiMode === 'server' ? '服务数据已连接' : '实时模拟数据'}</Status>
      </div>
    </Card>

    {loading && <div className="empty" role="status">正在加载分析数据...</div>}
    {error && !loading && <div className="empty error" role="alert">{error}</div>}

    <div className="stat-grid">{metrics.map(([label, value, trend]) => (
      <div className="stat-card" key={label}><span className="stat-label">{label}</span><strong>{value}</strong><small>{trend}</small></div>
    ))}</div>

    <MetricMetaPanel metrics={metaMetrics} period={report?.meta?.period ?? period} generatedAt={report?.meta?.generatedAt} Status={Status} />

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

    <Card title="保存的分析视图" subtitle="将当前维度组合保存为可复用评价视图">
      <div className="inline-form">
        <input aria-label="分析视图名称" placeholder="例如：近7天全局 ROI" value={viewName} onChange={(event) => setViewName(event.target.value)} />
        <button className="btn" onClick={() => void handleSaveView()} disabled={savingView || !viewName.trim()} data-testid="analytics.views.save">{savingView ? '保存中...' : '保存视图'}</button>
      </div>
      {views.length ? (
        <div className="analysis-view-card-grid">
          {views.map((view) => (
            <article className="analysis-view-card" key={view.id} data-testid={`analytics.views.card.${view.id}`}>
              <div className="analysis-view-card-head"><div><span className="eyebrow">保存视图</span><h4>{view.name}</h4></div><span className="status gray">{view.viewType}</span></div>
              <div className="analysis-view-card-meta"><span>维度：{Array.isArray(view.config?.dimensions) && view.config.dimensions.length ? (view.config.dimensions as string[]).map(dimensionLabel).join('、') : '默认维度'}</span><span>更新时间：{formatMetaTime(view.updatedAt)}</span></div>
              <div className="inline-actions">
                <button className="btn primary" onClick={() => void handleViewResult(view.id)} disabled={loadingViewResult && viewResultId === view.id} data-testid={`analytics.views.result.${view.id}`}>{loadingViewResult && viewResultId === view.id ? '加载中...' : '查看结果'}</button>
                <button className="btn outline" onClick={() => void handleDeleteView(view.id)}>删除</button>
              </div>
            </article>
          ))}
        </div>
      ) : <div className="empty" role="status">暂无保存的分析视图</div>}
      {viewResult && (
        <div className="view-result-panel" data-testid="analytics.view-result">
          <div className="view-result-head">
            <div>
              <strong>{viewResult.metric.name}</strong>
              <small>{viewResult.metric.formula}</small>
            </div>
            <span>生成于 {formatMetaTime(viewResult.generatedAt)}</span>
          </div>
          <div className="view-result-meta">
            <span>单位：{viewResult.metric.unit}</span>
            <span>来源：{viewResult.metric.source}</span>
            <span>口径：{viewResult.metric.attributionWindow}</span>
            <span>去重：{viewResult.metric.dedupRule}</span>
          </div>
          {viewResult.rows.length ? (
            <div className="table-panel">
              <table>
                <thead>
                  <tr>
                    {viewResult.dimensions.map((dimension) => <th key={dimension}>{dimensionLabel(dimension)}</th>)}
                    <th>指标值</th>
                  </tr>
                </thead>
                <tbody>
                  {viewResult.rows.map((row, index) => (
                    <tr key={index}>
                      {viewResult.dimensions.map((dimension) => <td key={dimension}>{row.dimensions[dimension] ?? '—'}</td>)}
                      <td>{formatMetricValue(row.value, viewResult.metric.unit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="empty" role="status">当前视图暂无聚合数据</div>}
          <div className="view-result-total">
            <span>合计（{viewResult.metric.aggregation}）</span>
            <strong>{formatMetricValue(viewResult.totalRow.value, viewResult.metric.unit)}</strong>
          </div>
          {viewResult.warnings.length > 0 && (
            <div className="view-result-warnings" role="status">
              {viewResult.warnings.map((warning) => <span key={warning}>{warning}</span>)}
            </div>
          )}
        </div>
      )}
    </Card>

    <Card title="AI 成本分析" subtitle="按供应商、模型与 Prompt 版本聚合生成任务的成本与成功率">
      {aiCost?.items?.length ? (
        <div className="table-panel">
          <table>
            <thead><tr><th>供应商</th><th>模型</th><th>Prompt 版本</th><th>任务</th><th>成功</th><th>失败</th><th>成本</th></tr></thead>
            <tbody>
              {aiCost.items.map((item, index) => (
                <tr key={index}><td>{item.provider}</td><td>{item.model}</td><td>{item.promptVersion || '—'}</td><td>{item.tasks}</td><td>{item.succeeded}</td><td>{item.failed}</td><td>¥{item.costAmount.toFixed(2)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="empty" role="status">暂无 AI 成本数据</div>}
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
