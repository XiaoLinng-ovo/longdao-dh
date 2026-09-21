import { useState } from 'react';
import { Card } from '../../components/ui';

type Props = { count: number; advanced: boolean; onCount: (value: number) => void; onAdvanced: () => void; onStart: () => void; running: boolean; disabled: boolean; error?: string; onRetry: () => void };

const strategyOptions = [
  { value: 'same-product', title: '保持当前商品（推荐）', description: '围绕当前商品生成不同表达' },
  { value: 'same-category', title: '替换为同类目商品', description: '使用同类商品扩展内容方向' },
  { value: 'custom-product', title: '使用自定义商品', description: '后续填写商品信息并定向生成' },
] as const;

export function FissionConfig({ count, advanced, onCount, onAdvanced, onStart, running, disabled, error, onRetry }: Props) {
  const [strategy, setStrategy] = useState<(typeof strategyOptions)[number]['value']>('same-product');

  return <Card title="裂变配置" subtitle="AI 组合人物、场景和文案变化">
    <div className="count-control"><span>裂变数量</span><div><button onClick={() => onCount(Math.max(1, count - 1))} aria-label="减少裂变数量">−</button><b>{count}</b><button onClick={() => onCount(Math.min(20, count + 1))} aria-label="增加裂变数量">+</button></div><small>支持 1-20 条</small></div>
    <button className="advanced-toggle" onClick={onAdvanced}>{advanced ? '⌃' : '⌄'} 高级选项（可选）</button>
    {advanced && <div className="advanced-box">
      <div className="selection-card-field">
        <div className="selection-card-heading"><span>裂变商品策略</span><small>点击卡片选择生成范围</small></div>
        <div className="selection-card-grid fission-strategy-grid" role="group" aria-label="裂变商品策略">
          {strategyOptions.map((option) => {
            const selected = strategy === option.value;
            return <button key={option.value} type="button" className={`selection-card${selected ? ' selected' : ''}`} aria-pressed={selected} data-testid={`content.fission.strategy.${option.value}`} onClick={() => setStrategy(option.value)}>
              <span className="selection-card-icon" aria-hidden="true">{selected ? '✓' : '○'}</span>
              <span className="selection-card-content"><strong>{option.title}</strong><small>{option.description}</small></span>
            </button>;
          })}
        </div>
      </div>
      <label>自定义方向<textarea placeholder="每行一个方向" /></label>
    </div>}
    {error && <div className="task-error" role="alert"><span>生成失败：{error}</span><button className="btn outline small" onClick={onRetry} data-testid="content.fission.retry">重试</button></div>}
    <button className="btn primary large full" onClick={onStart} disabled={running || disabled} data-testid="content.fission.generate">{running ? '正在生成...' : '开始生成裂变视频 ↗'}</button>
  </Card>;
}
