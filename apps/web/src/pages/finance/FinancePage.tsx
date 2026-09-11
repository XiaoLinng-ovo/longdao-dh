import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { DataTable } from '../../components/DataTable';
import { apiClient } from '../../services/api-client';
import type { FinanceReport } from '../../features/workspace/types';

type FinanceGetter = () => Promise<FinanceReport>;

function money(value: number): string {
  return `¥${Math.round(value).toLocaleString('zh-CN')}`;
}

type Props = {
  state: any;
  Card: React.ComponentType<any>;
  Stat: React.ComponentType<any>;
  getFinance?: FinanceGetter;
};

export function FinancePage({ state, Card, Stat, getFinance = apiClient.finance.get }: Props) {
  const [report, setReport] = useState<FinanceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    getFinance()
      .then((next) => { if (active) setReport(next); })
      .catch(() => { if (active) setError('财务数据暂时无法加载，请稍后重试。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [getFinance]);

  const items = useMemo(() => {
    if (report && report.items.length) return report.items;
    return state.campaigns.length
      ? state.campaigns
      : [{ id: 'demo', name: '618 美妆增长计划', budget: 50000, spend: 18200, roi: 3.2 }];
  }, [report, state.campaigns]);

  const summary = report?.summary;
  const metrics: Array<[string, string, string]> = summary
    ? [
        ['总预算', money(summary.budget), '本月'],
        ['已消耗', money(summary.spend), summary.budget > 0 ? `${(summary.spend / summary.budget * 100).toFixed(1)}% 使用率` : '0% 使用率'],
        ['归因 GMV', money(summary.gmv), '汇总'],
        ['净 ROI', summary.roi.toFixed(2), '健康'],
      ]
    : (staticSummary());

  return <>
    <PageHeader eyebrow="总览 · 财务" title="经营与财务看板" description="预算、消耗和回报的统一视图" />
    <div className="stat-grid">
      {metrics.map(([label, value, trend], index) => (
        <Stat key={label} label={label} value={value} trend={trend} tone={index === 1 ? 'orange' : index === 2 ? 'green' : index === 3 ? 'blue' : 'red'} />
      ))}
    </div>
    {loading && <div className="empty" role="status">正在加载财务数据...</div>}
    {error && !loading && <div className="empty error" role="alert">{error}</div>}
    <Card title="计划资金明细">
      <DataTable headers={['计划', '预算', '消耗', '归因 GMV', 'ROI']}>
        {items.map((item: any) => (
          <tr key={item.id}>
            <td>{item.name}</td>
            <td>{money(item.budget ?? 0)}</td>
            <td>{money(item.spend ?? 0)}</td>
            <td>{money(item.gmv ?? Math.round((item.spend ?? 0) * (item.roi || 3.2)))}</td>
            <td>{item.roi || 3.2}</td>
          </tr>
        ))}
      </DataTable>
    </Card>
  </>;
}

function staticSummary(): Array<[string, string, string]> {
  return [['总预算', '¥2.40M', '本月'], ['已消耗', '¥1.26M', '52.5% 使用率'], ['归因 GMV', '¥4.82M', '↑ 32.5%'], ['净 ROI', '3.85', '健康']];
}
