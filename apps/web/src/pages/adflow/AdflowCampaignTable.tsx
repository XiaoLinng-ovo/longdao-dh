import { Card, Status } from '../../components/ui';
import type { AdflowCampaign } from './AdflowPage';

type Props = {
  campaigns: AdflowCampaign[];
  onLaunch: (id: string) => void;
  onSubmitReview: (id: string) => void;
  onToggle: (id: string) => void;
  onToggleRule: (id: string, key: 'stopLoss' | 'autoScale') => void;
  onEdit: (id: string) => void;
  onWithdraw?: (id: string) => void;
  onSync?: (id: string) => void;
};

function statusTone(status: AdflowCampaign['status']): string {
  if (status === '投放中' || status === '放量投放') return 'green';
  if (status === '待审核') return 'amber';
  if (status === '已暂停') return 'orange';
  if (status === 'ROI异常') return 'red';
  return 'gray';
}

function ruleDecisionText(campaign: AdflowCampaign): string {
  const decision = campaign.ruleDecision;
  if (!decision) return campaign.status === '投放中' || campaign.status === '已暂停' ? '等待平台指标回传' : '未评估';
  if (decision.executionError) return '规则已触发，但平台执行失败：' + decision.executionError;
  if (decision.stopLossTriggered) {
    const suffix = decision.appliedAction === 'auto_pause' ? ' · 平台已暂停' : ' · 等待平台执行';
    return '已止损 · ROI ' + decision.roi + ' · ' + (decision.externalActionStatus ?? '未执行') + suffix;
  }
  if (decision.autoScaleTriggered) {
    const budgetText = decision.nextBudget != null ? ' · 预算 ¥' + decision.nextBudget : '';
    return '已放量 · ROI ' + decision.roi + ' · 允许 +' + decision.allowedBudgetIncreasePercent + '%' + budgetText + (decision.externalActionStatus ? ' · ' + decision.externalActionStatus : '');
  }
  return '已评估 · ROI ' + decision.roi + ' · 未触发';
}

function actionButton(campaign: AdflowCampaign, onLaunch: (id: string) => void, onSubmitReview: (id: string) => void, onToggle: (id: string) => void, onEdit: (id: string) => void, onWithdraw?: (id: string) => void, onSync?: (id: string) => void) {
  if (campaign.status === '草稿') {
    return <div className="inline-actions"><button className="btn outline small" onClick={() => onEdit(campaign.id)} data-testid="campaign.edit">编辑</button><button className="btn outline small" onClick={() => onSubmitReview(campaign.id)} data-testid="campaign.submit">提交审核</button><button className="btn primary small" onClick={() => onLaunch(campaign.id)} data-testid="campaign.launch">一键投放</button></div>;
  }
  if (campaign.status === '待审核') {
    return <div className="inline-actions"><button className="btn outline small" onClick={() => onEdit(campaign.id)} data-testid="campaign.edit">查看</button>{onWithdraw ? <button className="btn ghost small" onClick={() => onWithdraw(campaign.id)} data-testid="campaign.withdraw">撤回审核</button> : null}<span className="status amber">审核中，请到审核中心处理</span></div>;
  }
  if (campaign.status === '待投放') {
    return <div className="inline-actions"><button className="btn outline small" onClick={() => onEdit(campaign.id)} data-testid="campaign.edit">查看</button><button className="btn primary small" onClick={() => onLaunch(campaign.id)} data-testid="campaign.launch">投放</button>{onSync ? <button className="btn ghost small" onClick={() => onSync(campaign.id)} data-testid="campaign.sync">同步数据</button> : null}</div>;
  }
  if (campaign.status === '投放中' || campaign.status === '放量投放') {
    return <div className="inline-actions"><button className="btn outline small" onClick={() => onToggle(campaign.id)} data-testid="campaign.pause">暂停</button>{onSync ? <button className="btn ghost small" onClick={() => onSync(campaign.id)} data-testid="campaign.sync">同步数据</button> : null}</div>;
  }
  if (campaign.status === '已暂停' || campaign.status === 'ROI异常') {
    return <div className="inline-actions"><button className="btn outline small" onClick={() => onToggle(campaign.id)} data-testid="campaign.pause">恢复</button>{onSync ? <button className="btn ghost small" onClick={() => onSync(campaign.id)} data-testid="campaign.sync">同步数据</button> : null}</div>;
  }
  return <Status tone="gray">已结束</Status>;
}

export function AdflowCampaignTable({ campaigns, onLaunch, onSubmitReview, onToggle, onToggleRule, onEdit, onWithdraw, onSync }: Props) {
  return <Card title="投流计划" subtitle="支持草稿编辑、投放、暂停与恢复" className="mt">
    {campaigns.length ? <div className="campaign-card-grid">
      {campaigns.map((campaign) => <article className="campaign-card" key={campaign.id} data-testid={`campaign.card.${campaign.id}`}>
        <div className="campaign-card-head"><div><span className="eyebrow">投流计划</span><h4>{campaign.name}</h4></div><Status tone={statusTone(campaign.status)}>{campaign.status}</Status></div>
        <div className="campaign-card-video">关联视频：<b>{campaign.video}</b></div>
        <div className="campaign-card-metrics">
          <div><span>预算</span><strong>¥{campaign.budget.toLocaleString()}</strong></div>
          <div><span>消耗</span><strong>¥{campaign.spend.toLocaleString()}</strong></div>
          <div><span>曝光</span><strong>{campaign.views ? (campaign.views / 10000).toFixed(1) + 'W' : '-'}</strong></div>
          <div><span>ROI</span><strong>{campaign.roi || '-'}</strong></div>
        </div>
        <div className="campaign-card-rules"><div className="rule-flags"><button type="button" className={campaign.stopLoss ? 'flag on' : 'flag'} onClick={() => onToggleRule(campaign.id, 'stopLoss')} data-testid={'campaign.stoploss.' + campaign.id}>{campaign.stopLoss ? '止损开' : '止损关'}</button><button type="button" className={campaign.autoScale ? 'flag on' : 'flag'} onClick={() => onToggleRule(campaign.id, 'autoScale')} data-testid={'campaign.autoscale.' + campaign.id}>{campaign.autoScale ? '放量开' : '放量关'}</button></div><small className="rule-decision" data-testid={'campaign.decision.' + campaign.id}>{ruleDecisionText(campaign)}</small></div>
        {campaign.syncStatus && campaign.syncStatus !== 'synced' ? <div className="campaign-sync-status">数据同步：{campaign.syncStatus}</div> : null}
        <div className="campaign-card-actions">{actionButton(campaign, onLaunch, onSubmitReview, onToggle, onEdit, onWithdraw, onSync)}</div>
      </article>)}
    </div> : <div className="empty">保存一个计划后，会在这里看到投放状态。</div>}
  </Card>;
}
