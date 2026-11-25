import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState } from 'react';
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

export function FinancePage({ Card, Stat, getFinance = apiClient.finance.get }: Props) {
  const [report, setReport] = useState<FinanceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useFailureState('财务数据加载', true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setReport(null);
    setError('');
    getFinance()
      .then((next) => { if (active) setReport(next); })
      .catch(() => { if (active) setError('财务数据暂时无法加载，请稍后重试。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [getFinance]);

  const items = report?.items ?? [];

  const summary = report?.summary;
  const metrics: Array<[string, string, string]> = summary
    ? [
        ['总预算', money(summary.budget), ''],
        ['已消耗', money(summary.spend), summary.budget > 0 ? `${(summary.spend / summary.budget * 100).toFixed(1)}% 使用率` : '0% 使用率'],
        ['归因 GMV', money(summary.gmv), ''],
        ['净 ROI', summary.roi.toFixed(2), summary.spend > 0 ? '' : '暂无消耗'],
      ]
    : ['总预算', '已消耗', '归因 GMV', '净 ROI'].map((label): [string, string, string] => [label, '—', loading ? '待加载' : '暂无数据']);

  return <>
    <PageHeader eyebrow="总览 · 财务" title="经营与财务看板"  />
    <div className="stat-grid">
      {metrics.map(([label, value, trend], index) => (
        <Stat key={label} label={label} value={value} trend={trend} tone={index === 1 ? 'orange' : index === 2 ? 'green' : index === 3 ? 'blue' : 'red'} />
      ))}
    </div>
    {loading && <OperationProgress title="正在加载财务数据..." />}
    {error && !loading && <div className="empty error" role="alert">{error}</div>}
    <Card title="计划资金明细">
      {!loading && !error && items.length === 0 && <div className="empty">暂无计划资金明细。</div>}
      <DataTable headers={['计划', '预算', '消耗', '归因 GMV', 'ROI']}>
        {items.map((item: any) => (
          <tr key={item.id}>
            <td>{item.name}</td>
            <td>{money(item.budget ?? 0)}</td>
            <td>{money(item.spend ?? 0)}</td>
            <td>{money(item.gmv ?? 0)}</td>
            <td>{(item.roi ?? 0).toFixed(2)}</td>
          </tr>
        ))}
      </DataTable>
    </Card>
  </>;
}
