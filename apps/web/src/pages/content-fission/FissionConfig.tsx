import { OperationProgress } from '../../components/OperationProgress';
import { useState, type ReactNode } from 'react';
import { Card } from '../../components/ui';
import { Minus, Plus } from 'lucide-react';
import { FissionCountInput } from './FissionCountInput';

type Props = { activity?: ReactNode; maxCount?: number; count: number; advanced: boolean; sourceRemix?: boolean; aiOriginal?: boolean; onCount: (value: number) => void; onAdvanced: () => void; onStart: () => void; running: boolean; disabled: boolean; disabledReason?: string; error?: string; onRetry: () => void; onBlocked?: (message: string) => void };

const strategyOptions = [
  { value: 'same-product', title: '保持当前商品（推荐）' },
  { value: 'same-category', title: '替换为同类目商品' },
  { value: 'custom-product', title: '使用自定义商品' },
] as const;

export function FissionConfig({ activity, maxCount, count, advanced, sourceRemix = false, onCount, onAdvanced, onStart, running, disabled, disabledReason, error, onRetry, onBlocked }: Props) {
  const [strategy, setStrategy] = useState<(typeof strategyOptions)[number]['value']>('same-product');

  return <Card title="裂变配置">
    {activity ?? <OperationProgress active={running} title="正在裂变生成视频" />}
    <div className="count-control"><span>裂变数量</span><div>
      <button type="button" disabled={disabled || running || count <= 1} onClick={() => onCount(Math.max(1, count - 1))} aria-label="减少裂变数量" title="减少裂变数量"><Minus size={16} /></button>
      <FissionCountInput max={maxCount} value={count} onChange={onCount} disabled={disabled || running} label="裂变配置数量" />
      <button type="button" disabled={disabled || running || !Number.isSafeInteger(count + 1) || (maxCount !== undefined && count >= maxCount)} onClick={() => onCount(count + 1)} aria-label="增加裂变数量" title="增加裂变数量"><Plus size={16} /></button>
    </div></div>
    {!sourceRemix && <button className="advanced-toggle" onClick={onAdvanced}>{advanced ? '⌃' : '⌄'} 高级选项（可选）</button>}
    {!sourceRemix && advanced && <div className="advanced-box">
      <label className="selection-module fission-strategy-field">
        <span className="selection-module-heading"><span>裂变商品策略</span></span>
        <select
          className="ui-select selection-module-select"
          aria-label="裂变商品策略"
          value={strategy}
          onChange={(event) => setStrategy(event.target.value as typeof strategy)}
          data-testid="content.fission.strategy"
        >
          {strategyOptions.map((option) => (
            <option key={option.value} value={option.value}>{option.title}</option>
          ))}
        </select>

      </label>
      <label>自定义方向<textarea /></label>
    </div>}
    {error && <div className="task-error" role="alert"><span>生成失败：{error}</span><button className="btn outline small" onClick={onRetry} data-testid="content.fission.retry">重试</button></div>}
    <button className="btn primary large full" onClick={() => {
      if (disabledReason) {
        onBlocked?.(disabledReason);
        return;
      }
      onStart();
    }} disabled={running || disabled} data-testid="content.fission.generate">{running ? '正在生成...' : '开始生成裂变视频 ↗'}</button>
  </Card>;
}
