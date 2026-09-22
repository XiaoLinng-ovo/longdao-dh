import { Card, Status } from '../../components/ui';
import type { CampaignRules } from '../../features/workspace/types';

export type CampaignRuleThresholds = {
  stopLossSpend: number;
  stopLossRoi: number;
  autoScaleRoiMultiplier: number;
  autoScaleMaxBudgetIncreasePercent: number;
};

export const defaultRuleThresholds: CampaignRuleThresholds = {
  stopLossSpend: 300,
  stopLossRoi: 1,
  autoScaleRoiMultiplier: 1.2,
  autoScaleMaxBudgetIncreasePercent: 30,
};

export function ruleThresholdsFromRules(rules?: CampaignRules | null): CampaignRuleThresholds {
  return {
    stopLossSpend: rules?.stopLossThreshold?.spend ?? defaultRuleThresholds.stopLossSpend,
    stopLossRoi: rules?.stopLossThreshold?.roi ?? defaultRuleThresholds.stopLossRoi,
    autoScaleRoiMultiplier: rules?.autoScaleThreshold?.roiMultiplier ?? defaultRuleThresholds.autoScaleRoiMultiplier,
    autoScaleMaxBudgetIncreasePercent: rules?.autoScaleThreshold?.maxBudgetIncreasePercent ?? defaultRuleThresholds.autoScaleMaxBudgetIncreasePercent,
  };
}

export function rulesFromThresholds(stopLoss: boolean, autoScale: boolean, thresholds: CampaignRuleThresholds): CampaignRules {
  return {
    stopLoss,
    autoScale,
    stopLossThreshold: { spend: thresholds.stopLossSpend, roi: thresholds.stopLossRoi, durationHours: 24 },
    autoScaleThreshold: {
      roiMultiplier: thresholds.autoScaleRoiMultiplier,
      maxBudgetIncreasePercent: thresholds.autoScaleMaxBudgetIncreasePercent,
    },
  };
}

type Props = {
  stopLoss: boolean;
  autoScale: boolean;
  setStopLoss: (value: boolean) => void;
  setAutoScale: (value: boolean) => void;
  thresholds: CampaignRuleThresholds;
  setThresholds: (next: Partial<CampaignRuleThresholds>) => void;
};

function numberValue(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function AdflowRules({ stopLoss, autoScale, setStopLoss, setAutoScale, thresholds, setThresholds }: Props) {
  return <Card title="投放规则" subtitle="触发条件自动执行，避免预算浪费" className="adflow-rules-card">
    <div className="rule-grid">
      <div className={'rule-card' + (stopLoss ? ' on' : '')}>
        <button type="button" className="rule-toggle" onClick={() => setStopLoss(!stopLoss)} data-testid="campaign.rule.stoploss">
          <Status tone={stopLoss ? 'green' : 'gray'}>{stopLoss ? '已开启' : '已关闭'}</Status>
          <b>自动止损</b>
        </button>
        <div className="rule-thresholds">
          <label>触发消耗 ¥<input type="number" min={1} step={10} value={thresholds.stopLossSpend} disabled={!stopLoss} onChange={(event) => setThresholds({ stopLossSpend: numberValue(event.target.value, thresholds.stopLossSpend) })} data-testid="campaign.rule.stoploss.spend" /></label>
          <label>ROI 低于<input type="number" min={0} step={0.1} value={thresholds.stopLossRoi} disabled={!stopLoss} onChange={(event) => setThresholds({ stopLossRoi: numberValue(event.target.value, thresholds.stopLossRoi) })} data-testid="campaign.rule.stoploss.roi" /></label>
        </div>
        <p>消耗 ≥ 阈值后自动暂停投放，平台执行失败时保留本地状态并记录错误。</p>
      </div>
      <div className={'rule-card' + (autoScale ? ' on' : '')}>
        <button type="button" className="rule-toggle" onClick={() => setAutoScale(!autoScale)} data-testid="campaign.rule.autoscale">
          <Status tone={autoScale ? 'green' : 'gray'}>{autoScale ? '已开启' : '已关闭'}</Status>
          <b>自动放量</b>
        </button>
        <div className="rule-thresholds">
          <label>ROI 达目标<input type="number" min={1} step={0.1} value={thresholds.autoScaleRoiMultiplier} disabled={!autoScale} onChange={(event) => setThresholds({ autoScaleRoiMultiplier: numberValue(event.target.value, thresholds.autoScaleRoiMultiplier) })} data-testid="campaign.rule.autoscale.multiplier" />倍</label>
          <label>预算最多 +<input type="number" min={1} max={200} step={5} value={thresholds.autoScaleMaxBudgetIncreasePercent} disabled={!autoScale} onChange={(event) => setThresholds({ autoScaleMaxBudgetIncreasePercent: numberValue(event.target.value, thresholds.autoScaleMaxBudgetIncreasePercent) })} data-testid="campaign.rule.autoscale.maxIncrease" />%</label>
        </div>
        <p>ROI 达标后调用平台预算更新接口，本地预算与平台动作同步落库并写审计。</p>
      </div>
    </div>
  </Card>;
}
