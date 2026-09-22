import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { usePlatformData } from '../../services/data/usePlatformData';

type StatComponent = React.ComponentType<{ label: string; value: string; trend: string; tone?: string }>;

function money(value: number | undefined): string {
  if (!value) return '¥0';
  if (value >= 100000000) return `${(value / 100000000).toFixed(2)}亿`;
  if (value >= 10000) return `¥${(value / 10000).toFixed(0)}万`;
  return `¥${Math.round(value).toLocaleString('zh-CN')}`;
}

function roi(value: number | undefined): string {
  return value === undefined || value === 0 ? '0' : value.toFixed(2);
}

export function DataBoundDashboard({ Stat }: { Stat: StatComponent }) {
  const navigate = useNavigate();
  const { dashboard, catalog, campaigns, loading, error, refresh } = usePlatformData();

  const metrics: Array<[string, string, string, string]> = dashboard
    ? [
        ['累计 GMV', money(dashboard.gmv), '数据层 · 实时', 'red'],
        ['广告消耗', money(dashboard.spend), '数据层 · 实时', 'orange'],
        ['整体 ROI', roi(dashboard.roi), '数据层 · 实时', 'green'],
        ['有效商品', String(dashboard.productCount), `${dashboard.activeCampaignCount} 个计划 · ${catalog.length} 个目录商品`, 'blue'],
      ]
    : [
        ['累计 GMV', '—', '数据层 · 等待加载', 'red'],
        ['广告消耗', '—', '数据层 · 等待加载', 'orange'],
        ['整体 ROI', '—', '数据层 · 等待加载', 'green'],
        ['有效商品', '—', '数据层 · 等待加载', 'blue'],
      ];

  return <>
    <PageHeader
      eyebrow="经营总览 · Data Provider"
      title="数据绑定驾驶舱"
      description="由 usePlatformData 从 mock-api 或 server-api 拉取 dashboard、catalog 与 campaigns"
      actions={<button className="btn outline" onClick={refresh}>刷新数据</button>}
    />
    <div className="stat-grid">{metrics.map(([label, value, trend, tone]) => <Stat key={label} label={label} value={value} trend={trend} tone={tone} />)}</div>
    {loading && <div className="empty" role="status">数据服务正在加载...</div>}
    {error && !loading && <div className="empty error" role="alert">数据服务加载失败：{error}</div>}
    {!loading && !error && (
      <div className="dashboard-grid dashboard-summary-grid">
        <div className="card dashboard-summary-card">
          <h3>目录商品</h3>
          <p>{catalog.length} 条商品已通过资源映射读取。</p>
        </div>
        <div className="card dashboard-summary-card">
          <h3>投流计划</h3>
          <p>{campaigns.length} 条计划已通过资源映射读取。</p>
        </div>
      </div>
    )}
    <div className="recommend-card card dashboard-recommend-card"><div><span className="task-icon cyan">↗</span><b>返回旧版看板</b><span>旧 DashboardPage 仍保持未修改，可通过 /dashboard/legacy 访问。</span></div><button className="btn outline" onClick={() => navigate('/dashboard/legacy')}>打开原看板</button></div>
  </>;
}
