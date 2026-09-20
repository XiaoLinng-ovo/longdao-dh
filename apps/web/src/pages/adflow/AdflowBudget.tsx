import { Card } from '../../components/ui';
import type { AdflowBudgetAllocation } from '../../features/workspace/types';

type Props = {
  budget: number;
  allocation?: AdflowBudgetAllocation[];
  suggestedTargetRoi?: number;
  loading?: boolean;
  onSave: () => void;
};

const fallbackAllocation: AdflowBudgetAllocation[] = [
  { label: '测评对比', percentage: 36, amount: 0, color: '#fe2c55', reason: '真实使用前后对比' },
  { label: '种草推荐', percentage: 26, amount: 0, color: '#ff8a00', reason: '口播种草强化卖点' },
  { label: '场景种草', percentage: 20, amount: 0, color: '#2563eb', reason: '还原使用场景' },
  { label: '其余素材', percentage: 18, amount: 0, color: '#00b853', reason: '达人素材二次混剪' },
];

export function AdflowBudget({ budget, allocation, suggestedTargetRoi, loading, onSave }: Props) {
  const items = (allocation?.length ? allocation : fallbackAllocation).map((item) => ({
    ...item,
    amount: item.amount || Math.round(budget * item.percentage / 100),
  }));
  return <Card title="AI 预算分配方案" subtitle={loading ? '正在按素材预测效果重新分配…' : '按素材预测效果自动分配'}>
    {suggestedTargetRoi ? <div className="status blue">建议目标 ROI：{suggestedTargetRoi.toFixed(2)}</div> : null}
    <div className="budget-bars">
      {items.map((item) => (
        <div key={item.label}>
          <span>{item.label}<b>¥{Math.round(item.amount).toLocaleString()} ({item.percentage}%)</b></span>
          <i style={{ width: `${item.percentage}%`, background: item.color }} />
        </div>
      ))}
    </div>
    <button className="btn primary full" onClick={onSave}>保存预算方案</button>
  </Card>;
}
