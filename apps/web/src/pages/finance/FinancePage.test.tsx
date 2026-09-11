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

  it('falls back to campaign items and a static summary on failure', async () => {
    const getFinance = vi.fn().mockRejectedValue(new Error('down'));
    render(<MemoryRouter><FinancePage state={{ campaigns: [{ id: 'c1', name: '计划 A', budget: 10000, spend: 2000, roi: 3 }] }} Card={Card} Stat={Stat} getFinance={getFinance} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法加载'));
    expect(screen.getByText('计划 A')).toBeInTheDocument();
  });
});
