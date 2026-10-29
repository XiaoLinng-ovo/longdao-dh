import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { FinancePage } from './FinancePage';

const Card = ({ title, children }: any) => <section><h3>{title}</h3>{children}</section>;
const Stat = ({ label, value, trend }: any) => <div data-testid="stat"><span>{label}</span><strong>{value}</strong><small>{trend}</small></div>;

describe('FinancePage', () => {
  const state = { campaigns: [] };
  it('renders the finance summary from the service', async () => {
    const getFinance = vi.fn().mockResolvedValue({ summary: { budget: 2400000, spend: 1260000, gmv: 4820000, roi: 3.85 }, items: [{ id: 'c1', name: '618 美妆增长计划', budget: 50000, spend: 18200, gmv: 58000, roi: 3.2 }] });
    render(<MemoryRouter><FinancePage state={state} Card={Card} Stat={Stat} getFinance={getFinance} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('¥2,400,000')).toBeInTheDocument());
    expect(screen.getByText('52.5% 使用率')).toBeInTheDocument();
    expect(screen.getByText('618 美妆增长计划')).toBeInTheDocument();
  });

  it('shows the error without inventing a summary or reusing cached campaigns', async () => {
    const getFinance = vi.fn().mockRejectedValue(new Error('down'));
    render(<MemoryRouter><FinancePage state={{ campaigns: [{ id: 'c1', name: '计划 A', budget: 10000, spend: 2000, roi: 3 }] }} Card={Card} Stat={Stat} getFinance={getFinance} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法加载'));
    expect(screen.queryByText('计划 A')).not.toBeInTheDocument();
    expect(screen.queryByText('3.85')).not.toBeInTheDocument();
    expect(screen.getAllByText('暂无数据')).toHaveLength(4);
  });
  it('preserves actual zero ROI and GMV without a default multiplier', async () => {
    const getFinance = vi.fn().mockResolvedValue({ summary: { budget: 100, spend: 0, gmv: 0, roi: 0 }, items: [{ id: 'c1', name: '零消耗计划', budget: 100, spend: 0, gmv: 0, roi: 0 }] });
    render(<MemoryRouter><FinancePage state={state} Card={Card} Stat={Stat} getFinance={getFinance} /></MemoryRouter>);
    await screen.findByText('零消耗计划');
    expect(screen.getAllByText('0.00')).toHaveLength(2);
    expect(screen.queryByText('3.2')).not.toBeInTheDocument();
    expect(screen.getByText('暂无消耗')).toBeInTheDocument();
  });

  it('uses an empty response without resurrecting cached campaigns', async () => {
    const getFinance = vi.fn().mockResolvedValue({ summary: { budget: 0, spend: 0, gmv: 0, roi: 0 }, items: [] });
    render(<MemoryRouter><FinancePage state={{ campaigns: [{ id: 'old', name: '旧计划' }] }} Card={Card} Stat={Stat} getFinance={getFinance} /></MemoryRouter>);
    await screen.findByText('暂无计划资金明细。');
    expect(screen.queryByText('旧计划')).not.toBeInTheDocument();
  });
});
