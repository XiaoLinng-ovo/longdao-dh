import { Card, Status } from '../../components/ui';
import type { AdflowCampaign } from './AdflowPage';

type Props = {
  campaigns: AdflowCampaign[];
  onLaunch: (id: string) => void;
  onToggle: (id: string) => void;
  onToggleRule: (id: string, key: 'stopLoss' | 'autoScale') => void;
  onEdit: (id: string) => void;
};

function statusTone(status: AdflowCampaign['status']): string {
  if (status === '投放中' || status === '放量投放') return 'green';
  if (status === '已暂停') return 'orange';
  if (status === 'ROI异常') return 'red';
  return 'gray';
}

function actionButton(campaign: AdflowCampaign, onLaunch: (id: string) => void, onToggle: (id: string) => void, onEdit: (id: string) => void) {
  if (campaign.status === '草稿') {
    return <div className="inline-actions"><button className="btn outline small" onClick={() => onEdit(campaign.id)} data-testid="campaign.edit">编辑</button><button className="btn primary small" onClick={() => onLaunch(campaign.id)} data-testid="campaign.launch">一键投放</button></div>;
  }
  if (campaign.status === '投放中' || campaign.status === '放量投放') {
    return <button className="btn outline small" onClick={() => onToggle(campaign.id)} data-testid="campaign.pause">暂停</button>;
  }
  if (campaign.status === '已暂停' || campaign.status === 'ROI异常') {
    return <button className="btn outline small" onClick={() => onToggle(campaign.id)} data-testid="campaign.pause">恢复</button>;
  }
  return <Status tone="gray">已结束</Status>;
}

export function AdflowCampaignTable({ campaigns, onLaunch, onToggle, onToggleRule, onEdit }: Props) {
  return <Card title="投流计划" subtitle="支持草稿编辑、投放、暂停与恢复" className="mt"><div className="table-wrap"><table><thead><tr><th>计划名称</th><th>关联视频</th><th>预算</th><th>消耗</th><th>曝光</th><th>ROI</th><th>状态</th><th>止损/放量</th><th>操作</th></tr></thead><tbody>{campaigns.map((campaign) => <tr key={campaign.id}><td><b>{campaign.name}</b></td><td>{campaign.video}</td><td>¥{campaign.budget.toLocaleString()}</td><td>¥{campaign.spend.toLocaleString()}</td><td>{campaign.views ? (campaign.views / 10000).toFixed(1) + 'W' : '-'}</td><td>{campaign.roi || '-'}</td><td><Status tone={statusTone(campaign.status)}>{campaign.status}</Status></td><td><div className="rule-flags"><button type="button" className={campaign.stopLoss ? 'flag on' : 'flag'} onClick={() => onToggleRule(campaign.id, 'stopLoss')} data-testid={'campaign.stoploss.' + campaign.id}>{campaign.stopLoss ? '止损开' : '止损关'}</button><button type="button" className={campaign.autoScale ? 'flag on' : 'flag'} onClick={() => onToggleRule(campaign.id, 'autoScale')} data-testid={'campaign.autoscale.' + campaign.id}>{campaign.autoScale ? '放量开' : '放量关'}</button></div></td><td>{actionButton(campaign, onLaunch, onToggle, onEdit)}</td></tr>)}</tbody></table>{!campaigns.length && <div className="empty">保存一个计划后，会在这里看到投放状态。</div>}</div></Card>;
}
