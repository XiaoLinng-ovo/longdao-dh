import { useMemo, useState } from 'react';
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

const statuses: AdflowCampaign['status'][] = ['草稿', '待审核', '待投放', '投放中', '放量投放', 'ROI异常', '已暂停', '已结束'];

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
  if (campaign.status === '草稿') return <div className="inline-actions"><button className="btn outline small" onClick={() => onEdit(campaign.id)} data-testid="campaign.edit">编辑</button><button className="btn outline small" onClick={() => onSubmitReview(campaign.id)} data-testid="campaign.submit">提交审核</button><button className="btn primary small" onClick={() => onLaunch(campaign.id)} data-testid="campaign.launch">一键投放</button></div>;
  if (campaign.status === '待审核') return <div className="inline-actions"><button className="btn outline small" onClick={() => onEdit(campaign.id)} data-testid="campaign.edit">查看</button>{onWithdraw ? <button className="btn ghost small" onClick={() => onWithdraw(campaign.id)} data-testid="campaign.withdraw">撤回审核</button> : null}<span className="status amber">审核中，请到审核中心处理</span></div>;
  if (campaign.status === '待投放') return <div className="inline-actions"><button className="btn outline small" onClick={() => onEdit(campaign.id)} data-testid="campaign.edit">查看</button><button className="btn primary small" onClick={() => onLaunch(campaign.id)} data-testid="campaign.launch">投放</button>{onSync ? <button className="btn ghost small" onClick={() => onSync(campaign.id)} data-testid="campaign.sync">同步数据</button> : null}</div>;
  if (campaign.status === '投放中' || campaign.status === '放量投放') return <div className="inline-actions"><button className="btn outline small" onClick={() => onToggle(campaign.id)} data-testid="campaign.pause">暂停</button>{onSync ? <button className="btn ghost small" onClick={() => onSync(campaign.id)} data-testid="campaign.sync">同步数据</button> : null}</div>;
  if (campaign.status === '已暂停' || campaign.status === 'ROI异常') return <div className="inline-actions"><button className="btn outline small" onClick={() => onToggle(campaign.id)} data-testid="campaign.pause">恢复</button>{onSync ? <button className="btn ghost small" onClick={() => onSync(campaign.id)} data-testid="campaign.sync">同步数据</button> : null}</div>;
  return <Status tone="gray">已结束</Status>;
}

export function AdflowCampaignTable({ campaigns, onLaunch, onSubmitReview, onToggle, onToggleRule, onEdit, onWithdraw, onSync }: Props) {
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('');
  const filteredCampaigns = useMemo(() => campaigns.filter((campaign) => {
    const query = keyword.trim().toLocaleLowerCase();
    const matchesKeyword = !query || `${campaign.name} ${campaign.video}`.toLocaleLowerCase().includes(query);
    return matchesKeyword && (!status || campaign.status === status);
  }), [campaigns, keyword, status]);

  return <Card title="投流计划" className="mt">
    <div className="campaign-list-toolbar" aria-label="投流计划筛选">
      <label><span>关键词</span><input type="search" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索计划或关联视频" aria-label="搜索计划或关联视频" /></label>
      <label><span>状态</span><select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="按状态筛选"><option value="">全部状态</option>{statuses.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
      {(keyword || status) && <button type="button" className="btn ghost small" onClick={() => { setKeyword(''); setStatus(''); }}>清除筛选</button>}
      <span className="campaign-list-count">显示 {filteredCampaigns.length} / {campaigns.length} 条</span>
    </div>
    {filteredCampaigns.length ? <div className="campaign-table-scroll"><table className="campaign-table">
      <thead><tr><th>计划</th><th>状态</th><th>预算 / 消耗</th><th>曝光</th><th>ROI</th><th>自动规则</th><th>操作</th></tr></thead>
      <tbody>{filteredCampaigns.map((campaign) => <tr key={campaign.id} data-testid={`campaign.card.${campaign.id}`}>
        <td className="campaign-table-name"><strong>{campaign.name}</strong><span>关联视频：{campaign.video}</span>{campaign.syncStatus && campaign.syncStatus !== 'synced' && <small className="campaign-sync-status">数据同步：{campaign.syncStatus}</small>}</td>
        <td><Status tone={statusTone(campaign.status)}>{campaign.status}</Status></td>
        <td><strong>¥{campaign.budget.toLocaleString()}</strong><span className="campaign-table-muted">消耗 ¥{campaign.spend.toLocaleString()}</span></td>
        <td>{campaign.views ? `${(campaign.views / 10000).toFixed(1)}W` : '-'}</td>
        <td className="campaign-table-roi">{campaign.roi || '-'}</td>
        <td><div className="campaign-table-rules"><button type="button" className={campaign.stopLoss ? 'flag on' : 'flag'} onClick={() => onToggleRule(campaign.id, 'stopLoss')} data-testid={'campaign.stoploss.' + campaign.id}>{campaign.stopLoss ? '止损开' : '止损关'}</button><button type="button" className={campaign.autoScale ? 'flag on' : 'flag'} onClick={() => onToggleRule(campaign.id, 'autoScale')} data-testid={'campaign.autoscale.' + campaign.id}>{campaign.autoScale ? '放量开' : '放量关'}</button><small className="rule-decision" data-testid={'campaign.decision.' + campaign.id}>{ruleDecisionText(campaign)}</small></div></td>
        <td className="campaign-table-actions">{actionButton(campaign, onLaunch, onSubmitReview, onToggle, onEdit, onWithdraw, onSync)}</td>
      </tr>)}</tbody>
    </table></div> : <div className="empty" role="status">{campaigns.length ? '没有符合筛选条件的投流计划。' : '保存一个计划后，会在这里看到投放状态。'}</div>}
  </Card>;
}
