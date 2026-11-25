import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { apiClient } from '../../services/api-client';
import type { DashboardSnapshot } from '../../features/workspace/types';
import { DashboardWidgets } from './DashboardWidgets';

type DashboardGetter = () => Promise<DashboardSnapshot>;

type Props = {
  Card?: React.ComponentType<any>;
  Stat: React.ComponentType<any>;
  Status?: React.ComponentType<any>;
  getDashboard?: DashboardGetter;
};

function money(value: number): string {
  if (value >= 100000000) return `${(value / 100000000).toFixed(2)}亿`;
  if (value >= 10000) return `¥${(value / 10000).toFixed(0)}万`;
  return `¥${Math.round(value).toLocaleString('zh-CN')}`;
}

function roi(value: number): string {
  return value === 0 ? '0' : value.toFixed(2);
}

const staticMetrics: Array<[string, string, string, string]> = [
  ['累计 GMV', '¥4.82M', '↑ 32.5% 环比', 'red'],
  ['广告消耗', '¥1.26M', '↑ 18.2% 环比', 'orange'],
  ['整体 ROI', '3.85', '↑ 0.42 环比', 'green'],
  ['有效商品', '128', '↑ 24 个本周新增', 'blue'],
];

export function DashboardPage({ Stat, getDashboard = apiClient.dashboard.get }: Props) {
  const navigate = useNavigate();
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useFailureState('经营总览加载', true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    getDashboard()
      .then((next) => { if (active) setSnapshot(next); })
      .catch(() => { if (active) setError('经营总览暂时无法加载，请稍后重试。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [getDashboard]);

  const metrics: Array<[string, string, string, string]> = snapshot
    ? [
        ['累计 GMV', money(snapshot.gmv), '', 'red'],
        ['广告消耗', money(snapshot.spend), '', 'orange'],
        ['整体 ROI', roi(snapshot.roi), '', 'green'],
        ['有效商品', String(snapshot.productCount), snapshot.activeCampaignCount ? `${snapshot.activeCampaignCount} 个计划投放中` : '', 'blue'],
      ]
    : staticMetrics;

  return <>
    <PageHeader eyebrow="经营总览" title="品牌增长驾驶舱"  actions={<button className="btn primary" onClick={() => navigate('/product-selection')}>开始新流程 ↗</button>} />
    <div className="stat-grid">{metrics.map(([label, value, trend, tone]) => <Stat key={label} label={label} value={value} trend={trend} tone={tone} />)}</div>
    {loading && <OperationProgress title="正在加载经营数据..." />}
    {error && !loading && <div className="empty error" role="alert">{error}</div>}
    <DashboardWidgets />
  </>;
}
