import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { OperationsPage } from './OperationsPage';

const Card = ({ title, children }: any) => <section><h3>{title}</h3>{children}</section>;
const Stat = ({ label, value, trend }: any) => <div data-testid="stat"><span>{label}</span><strong>{value}</strong><small>{trend}</small></div>;

describe('OperationsPage', () => {
  const baseState = { selectedProductIds: ['p1'], selectedVideoIds: ['v1'], approved: true, campaigns: [{ id: 'c1', status: '投放中' }] };
  it('shows workflow progress and fallback KPIs', async () => {
    const getDashboard = vi.fn().mockResolvedValue({ gmv: 1280000, orders: 800, spend: 400000, roi: 3.2, refundRate: 1, productCount: 10, activeCampaignCount: 3, pendingMaterialCount: 2 });
    render(<MemoryRouter><OperationsPage state={baseState} Card={Card} Stat={Stat} getDashboard={getDashboard} /></MemoryRouter>);
    expect(screen.getByText('本次工作流')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('¥128万')).toBeInTheDocument());
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('reports a recoverable error when the dashboard service fails', async () => {
    const getDashboard = vi.fn().mockRejectedValue(new Error('down'));
    render(<MemoryRouter><OperationsPage state={baseState} Card={Card} Stat={Stat} getDashboard={getDashboard} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('无法加载'));
    expect(screen.getByText('¥1.28M')).toBeInTheDocument();
  });
});
