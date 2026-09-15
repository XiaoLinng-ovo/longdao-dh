import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AnalyticsPage } from './AnalyticsPage';
import type { AnalyticsReport, AnalyticsView, AnalyticsViewCreateInput } from '../../features/workspace/types';

const Card = ({ title, children }: { title?: string; children: ReactNode }) => <section><h3>{title}</h3>{children}</section>;
const Status = ({ children, tone }: { children: ReactNode; tone?: string }) => <span data-tone={tone}>{children}</span>;
const TrendChart = ({ series }: { series: unknown }) => <div data-testid="trend.chart">{JSON.stringify(series)}</div>;
const Funnel = ({ stages }: { stages: unknown[] }) => <div data-testid="funnel.chart">{stages.length} stages</div>;

const reportWithData: AnalyticsReport = {
  summary: { gmv: 4820000, orders: 28640, spend: 1260000, roi: 3.85, refundRate: 1.8 },
  contentFunnel: [
    { label: '选品池', value: 100, color: '#fe2c55' },
    { label: '成交', value: 22, color: '#00b853' },
  ],
  trafficFunnel: [],
  roiTrend: [{ label: 'ROI', color: '#fe2c55', points: [{ label: '05-01', value: 60 }, { label: '05-15', value: 80 }] }],
  channelContribution: [
    { label: '抖音', value: 62, color: '#fe2c55' },
    { label: '小红书', value: 21, color: '#ff8a00' },
  ],
  suggestions: [
    { id: 's1', title: '增加国货护肤赛道预算', description: '25-30 岁女性 CTR 更高', severity: 'critical', applied: false },
    { id: 's2', title: '降低夜间低效时段出价', description: '凌晨转化率偏低', severity: 'warning', applied: false },
  ],
};

const emptyReport: AnalyticsReport = {
  summary: { gmv: 0, orders: 0, spend: 0, roi: 0, refundRate: 0 },
  contentFunnel: [], trafficFunnel: [], roiTrend: [], channelContribution: [], suggestions: [],
};

const defaultProps = {
  state: { selectedProductIds: ['p1'] },
  notify: vi.fn(),
  Card,
  Status,
  TrendChart,
  Funnel,
  getViews: vi.fn().mockResolvedValue([]),
  saveView: vi.fn(async (input: AnalyticsViewCreateInput): Promise<AnalyticsView> => ({ id: 'v1', workspaceId: 'ws-1', name: input.name, viewType: input.viewType, config: input.config, createdBy: 'u1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })),
  deleteView: vi.fn().mockResolvedValue({ deleted: true, id: 'v1' }),
  exportAnalytics: vi.fn().mockResolvedValue('a,b\n1,2'),
};

describe('AnalyticsPage', () => {
  it('renders loading then a populated report with metric, funnel, trend and channel sections', async () => {
    let resolveReport: (report: AnalyticsReport) => void = () => {};
    const getAnalytics = vi.fn().mockReturnValue(new Promise<AnalyticsReport>((resolve) => { resolveReport = resolve; }));
    render(<AnalyticsPage {...defaultProps} getAnalytics={getAnalytics} />);

    expect(screen.getByText(/正在加载分析数据/)).toBeInTheDocument();
    resolveReport(reportWithData);
    await waitFor(() => expect(screen.getByText(/482万/)).toBeInTheDocument());
    expect(screen.getByText('28,640')).toBeInTheDocument();
    expect(screen.getByText('3.85')).toBeInTheDocument();
    expect(screen.getByText('1.8%')).toBeInTheDocument();
    expect(screen.getByTestId('funnel.chart')).toBeInTheDocument();
    expect(screen.getByTestId('trend.chart')).toHaveTextContent('ROI');
    expect(screen.getByText('抖音')).toBeInTheDocument();
    expect(screen.getByText('小红书')).toBeInTheDocument();
    expect(getAnalytics).toHaveBeenCalledWith({ period: '7d', productId: '' });
  });

  it('renders a recoverable error state when analytics cannot load', async () => {
    const getAnalytics = vi.fn().mockRejectedValue(new Error('down'));
    render(<AnalyticsPage {...defaultProps} getAnalytics={getAnalytics} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('分析数据暂时无法加载'));
  });

  it('applies the first suggestion and notifies the operator', async () => {
    const notify = vi.fn();
    render(<AnalyticsPage {...defaultProps} notify={notify} getAnalytics={vi.fn().mockResolvedValue(reportWithData)} />);
    await waitFor(() => expect(screen.getByText('增加国货护肤赛道预算')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('analytics.suggestion'));
    expect(notify).toHaveBeenCalledWith('建议已应用到投流策略');
    expect(screen.getByTestId('analytics.suggestion')).toHaveTextContent('已应用');
  });

  it('renders every suggestion and locks an already applied one', async () => {
    render(<AnalyticsPage {...defaultProps} getAnalytics={vi.fn().mockResolvedValue(reportWithData)} />);
    await waitFor(() => expect(screen.getByText('增加国货护肤赛道预算')).toBeInTheDocument());
    expect(screen.getByText('降低夜间低效时段出价')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('analytics.suggestion'));
    expect(screen.getByTestId('analytics.suggestion.s2')).toBeEnabled();
    fireEvent.click(screen.getByTestId('analytics.suggestion.s2'));
    expect(screen.getByTestId('analytics.suggestion.s2')).toBeDisabled();
    expect(screen.getByTestId('analytics.suggestion.s2')).toHaveTextContent('已应用');
  });

  it('saves and deletes an analytics view', async () => {
    const notify = vi.fn();
    const getViews = vi.fn().mockResolvedValue([]);
    render(<AnalyticsPage {...defaultProps} notify={notify} getViews={getViews} getAnalytics={vi.fn().mockResolvedValue(emptyReport)} />);
    await waitFor(() => expect(screen.getByText('暂无保存的分析视图')).toBeInTheDocument());

    fireEvent.change(screen.getByPlaceholderText('例如：近7天全局 ROI'), { target: { value: '近7天全局 ROI' } });
    fireEvent.click(screen.getByTestId('analytics.views.save'));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('分析视图已保存'));
    expect(screen.getByText('近7天全局 ROI')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('分析视图已删除'));
    expect(screen.queryByText('近7天全局 ROI')).not.toBeInTheDocument();
  });

  it('exports the current analytics report as csv', async () => {
    const notify = vi.fn();
    const exportAnalytics = vi.fn().mockResolvedValue('a,b\n1,2');
    render(<AnalyticsPage {...defaultProps} notify={notify} exportAnalytics={exportAnalytics} getAnalytics={vi.fn().mockResolvedValue(reportWithData)} />);
    await screen.findByText('增加国货护肤赛道预算');
    fireEvent.click(screen.getByTestId('analytics.export'));
    await waitFor(() => expect(exportAnalytics).toHaveBeenCalledWith('7d'));
    expect(notify).toHaveBeenCalledWith('报告已导出');
  });

  it('exposes the full empty states when there is no data', async () => {
    render(<AnalyticsPage {...defaultProps} getAnalytics={vi.fn().mockResolvedValue(emptyReport)} />);
    await waitFor(() => expect(screen.getByText('暂无漏斗数据')).toBeInTheDocument());
    expect(screen.getByText('当前周期暂无足够正向 ROI 趋势数据')).toBeInTheDocument();
    expect(screen.getByText('暂无渠道贡献数据')).toBeInTheDocument();
    expect(screen.getByText('暂无可执行的增长建议')).toBeInTheDocument();
  });
});
