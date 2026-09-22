import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import {
  useCampaignsQuery,
  useDashboardQuery,
  useProductsQuery,
  useVideoMaterialsQuery,
} from '../../services/data/query-hooks';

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

export function QueryBoundDashboard({ Stat }: { Stat: StatComponent }) {
  const navigate = useNavigate();
  const dashboardQuery = useDashboardQuery();
  const productsQuery = useProductsQuery();
  const campaignsQuery = useCampaignsQuery();
  const videoMaterialsQuery = useVideoMaterialsQuery();

  const dashboard = dashboardQuery.data;
  const loading = [dashboardQuery, productsQuery, campaignsQuery, videoMaterialsQuery].some((query) => query.isLoading);
  const error = dashboardQuery.error ?? productsQuery.error ?? campaignsQuery.error ?? videoMaterialsQuery.error;
  const errorMessage = error instanceof Error ? error.message : '数据加载失败';

  const refresh = () => {
    dashboardQuery.refetch();
    productsQuery.refetch();
    campaignsQuery.refetch();
    videoMaterialsQuery.refetch();
  };

  const metrics: Array<[string, string, string, string]> = dashboard
    ? [
        ['累计 GMV', money(dashboard.gmv), 'TanStack Query · 实时', 'red'],
        ['广告消耗', money(dashboard.spend), 'TanStack Query · 实时', 'orange'],
        ['整体 ROI', roi(dashboard.roi), 'TanStack Query · 实时', 'green'],
        ['有效商品', String(dashboard.productCount), `${dashboard.activeCampaignCount} 个计划 · ${productsQuery.data?.length ?? 0} 个目录商品`, 'blue'],
      ]
    : [
        ['累计 GMV', '—', 'TanStack Query · 等待加载', 'red'],
        ['广告消耗', '—', 'TanStack Query · 等待加载', 'orange'],
        ['整体 ROI', '—', 'TanStack Query · 等待加载', 'green'],
        ['有效商品', '—', 'TanStack Query · 等待加载', 'blue'],
      ];

  return (
    <>
      <PageHeader
        eyebrow="经营总览 · TanStack Query"
        title="Query 绑定驾驶舱"
        description="基于 @tanstack/react-query 包装 dashboard、商品、计划与素材资源的轻量数据层"
        actions={<button className="btn outline" onClick={refresh}>刷新数据</button>}
      />
      <div className="stat-grid">{metrics.map(([label, value, trend, tone]) => <Stat key={label} label={label} value={value} trend={trend} tone={tone} />)}</div>
      {loading && <div className="empty" role="status">Query 数据服务正在加载...</div>}
      {error && !loading && <div className="empty error" role="alert">Query 数据服务加载失败：{errorMessage}</div>}
      {!loading && !error && (
        <div className="dashboard-grid dashboard-summary-grid">
          <div className="card dashboard-summary-card"><h3>目录商品</h3><p>{productsQuery.data?.length ?? 0} 条商品已通过 useProductsQuery 读取。</p></div>
          <div className="card dashboard-summary-card"><h3>投流计划</h3><p>{campaignsQuery.data?.length ?? 0} 条计划已通过 useCampaignsQuery 读取。</p></div>
          <div className="card dashboard-summary-card"><h3>视频素材</h3><p>{videoMaterialsQuery.data?.length ?? 0} 条素材已通过 useVideoMaterialsQuery 读取。</p></div>
        </div>
      )}
      <div className="recommend-card card dashboard-recommend-card">
        <div>
          <span className="task-icon cyan">↗</span>
          <b>返回旧版看板</b>
          <span>旧 DashboardPage 仍保持未修改，可通过导航访问原 /dashboard。</span>
        </div>
        <button className="btn outline" onClick={() => navigate('/dashboard')}>打开原看板</button>
      </div>
    </>
  );
}
