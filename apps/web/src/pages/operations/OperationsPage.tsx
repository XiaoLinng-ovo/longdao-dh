import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { apiClient } from '../../services/api-client';
import { operationSteps } from '../../features/operations/operation-data';
import type { DashboardSnapshot } from '../../features/workspace/types';

type DashboardGetter = () => Promise<DashboardSnapshot>;

type Props = {
  state: any;
  Card: React.ComponentType<any>;
  Stat: React.ComponentType<any>;
  getDashboard?: DashboardGetter;
};

function money(value: number): string {
  if (value >= 100000000) return `${(value / 100000000).toFixed(2)}亿`;
  if (value >= 10000) return `¥${(value / 10000).toFixed(0)}万`;
  return `¥${Math.round(value).toLocaleString('zh-CN')}`;
}

export function OperationsPage({ state, Card, Stat, getDashboard = apiClient.dashboard.get }: Props) {
  const navigate = useNavigate();
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [error, setError] = useFailureState('运营数据加载', true);

  useEffect(() => {
    let active = true;
    getDashboard()
      .then((next) => { if (active) setSnapshot(next); })
      .catch(() => { if (active) setError('运营数据暂时无法加载，请稍后重试。'); });
    return () => { active = false; };
  }, [getDashboard]);

  const done = [state.selectedProductIds.length > 0, state.selectedVideoIds.length > 0, state.approved, state.campaigns.some((c: any) => c.status === '投放中')];
  const runningCampaigns = state.campaigns.filter((c: any) => c.status === '投放中').length;
  const pendingMaterials = state.approved ? 0 : 5;

  const weeklyGmv = snapshot ? money(snapshot.gmv) : '¥1.28M';
  const weeklyTrend = snapshot ? undefined : '↑ 21.4%';
  const activeCampaigns = snapshot ? snapshot.activeCampaignCount : runningCampaigns;
  const pendingReview = snapshot ? snapshot.pendingMaterialCount : pendingMaterials;
  const completionRate = `${Math.round(done.filter(Boolean).length / done.length * 100)}%`;

  return <>
    <PageHeader eyebrow="总览 · 运营" title="运营流程进度"  />
    <Card title="本次工作流" >
      <div className="operation-steps">
        {operationSteps.map((step, index) => (
          <button key={step.path} onClick={() => navigate(step.path)}>
            <span className={done[index] ? 'done' : ''}>{done[index] ? '✓' : index + 1}</span>
            <b>{step.label}</b>
            <small>{done[index] ? '已完成' : '待处理'}</small>
          </button>
        ))}
      </div>
    </Card>
    {error && <div className="empty error" role="alert">{error}</div>}
    <div className="stat-grid">
      <Stat label="本周 GMV" value={weeklyGmv} trend={weeklyTrend} />
      <Stat label="活跃计划" value={String(activeCampaigns)} tone="green" />
      <Stat label="素材异常" value={String(pendingReview)} trend={pendingReview > 0 ? '需要处理' : '已清空'} tone="orange" />
      <Stat label="任务完成率" value={completionRate} tone="blue" />
    </div>
  </>;
}
