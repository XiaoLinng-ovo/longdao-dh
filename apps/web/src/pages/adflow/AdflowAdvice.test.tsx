import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AdflowAudience } from './AdflowAudience';
import { AdflowBudget } from './AdflowBudget';

describe('投流建议真实数据状态', () => {
  it('does not invent audience percentages when no insight is returned', () => {
    render(<AdflowAudience />);
    expect(screen.getByRole('status')).toHaveTextContent('暂无人群建议');
    expect(screen.queryByText('72%')).not.toBeInTheDocument();
  });
  it('does not offer a budget plan without an allocation', () => {
    render(<AdflowBudget budget={10000} onSave={vi.fn()} />);
    expect(screen.getByRole('button', { name: '保存预算方案' })).toBeDisabled();
    expect(screen.queryByText('¥3,600 (36%)')).not.toBeInTheDocument();
  });
  it('preserves a suggested zero amount instead of recomputing it', () => {
    const onSave = vi.fn();
    render(<AdflowBudget budget={10000} allocation={[{ label: '素材A', amount: 0, percentage: 36, color: '#000', reason: '暂停' }]} onSave={onSave} />);
    expect(screen.getByText('¥0 (36%)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存预算方案' }));
    expect(onSave).toHaveBeenCalledOnce();
  });
});
