import { Card, Status } from '../../components/ui';

type Props = { stopLoss: boolean; autoScale: boolean; setStopLoss: (value: boolean) => void; setAutoScale: (value: boolean) => void };

export function AdflowRules({ stopLoss, autoScale, setStopLoss, setAutoScale }: Props) {
  return <Card title="投放规则" subtitle="触发条件自动执行，避免预算浪费" className="mt">
    <div className="rule-grid">
      <button type="button" className={'rule-card' + (stopLoss ? ' on' : '')} onClick={() => setStopLoss(!stopLoss)} data-testid="campaign.rule.stoploss">
        <Status tone={stopLoss ? 'green' : 'gray'}>{stopLoss ? '已开启' : '已关闭'}</Status>
        <b>自动止损</b>
        <p>消耗 ≥¥300 且持续 ≥24 小时、ROI&lt;1 时自动暂停投放</p>
      </button>
      <button type="button" className={'rule-card' + (autoScale ? ' on' : '')} onClick={() => setAutoScale(!autoScale)} data-testid="campaign.rule.autoscale">
        <Status tone={autoScale ? 'green' : 'gray'}>{autoScale ? '已开启' : '已关闭'}</Status>
        <b>自动放量</b>
        <p>ROI&gt;目标值 120% 时自动提高预算上限</p>
      </button>
    </div>
  </Card>;
}
